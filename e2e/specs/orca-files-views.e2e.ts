
import type { OrcaCommit } from "../../ts/bindings/OrcaCommit";
import type { OrcaCommitFile } from "../../ts/bindings/OrcaCommitFile";
import type { OrcaCommitFiles } from "../../ts/bindings/OrcaCommitFiles";
import type { OrcaCommitList } from "../../ts/bindings/OrcaCommitList";
import type { OrcaDiffRow } from "../../ts/bindings/OrcaDiffRow";
import type { OrcaDir } from "../../ts/bindings/OrcaDir";
import type { OrcaFileDiff } from "../../ts/bindings/OrcaFileDiff";
import type { OrcaGitWorktree } from "../../ts/bindings/OrcaGitWorktree";
import type { OrcaLocalBranch } from "../../ts/bindings/OrcaLocalBranch";
import type { OrcaRemoteBranch } from "../../ts/bindings/OrcaRemoteBranch";
import type { OrcaSaved } from "../../ts/bindings/OrcaSaved";
import { type GivenFile, callsOf, copiedTexts, count, huge, note, databaseCell, databaseColumn, databaseProfile, databaseRecords, databaseSchema, databaseSchemaTable, databaseSqlResult, databaseSqlRun, databaseSqlStatement, databaseStructure, databaseTable, emitEvent, holds, mock, mocks, onceId, orcaRow, orcaTerminal, orcaWorktree, popoutTab, rejects, release, sendFiles, sendPopout, sendStream, settle, stubClipboard, textsOf, timers, waitForCalls, waitForCard, waitForCount, CARDS, CARD, isoDate, setClock } from "../support";
import { caretOffset, claudeTab, CONTENT, filesToggle, onThisMachine, openOrca, orcaOverview, pickItem, sample, selectedTab, selectProject, setCaret, showAgain, streamList, studio, tabOf, tabTitles, typeIn, waitForText, worktrees, dirOf, doublePress, fileChange as change, fileDirtyMarks as dirtyMarks, fileNames as names, fileRoot as root, fileRootIgnored as rootIgnored, fileRow as row, fileSaved as saved, fileStateText as stateText, fileText as text, focusBack, openOrcaA as openA, openOrcaFiles as openFiles, openOrcaFileWith as openFileWith, modeButton, openMarkdown, parts, patched, rich, rightClickRow, rightClickTab } from "../orca-support";

describe("orca: file pane views, git, database and drop (A-22, A-24, A-25, A-27, A-31, A-42, A-43, A-47, A-52)", () => {
  const claude = claudeTab("example-app");
  const zsh = "orca:term_example-app_zsh";
  const type = typeIn;
  const waitForColors = async () => {
    await browser.waitUntil(() => browser.execute("return typeof hljs !== 'undefined'"), { timeoutMsg: "highlight.js was never read" });
    await browser.execute("return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
  };

  // A-22: the download of a file of a saved environment. Rust opens the save dialog and writes where it says; the page sends the worktree, the path from it and the saved environment, and never a place to save. A file of this machine has no such item.
  const STUDIO = "Studio";
  const openStudioFiles = async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio), { orca_terminal_read: ["$"], orca_files_list: root(), orca_files_ignored: rootIgnored });
    await selectProject("example-app");
    await filesToggle().click();
    await waitForCount("#orca-files-tree .orca-file", 4);
  };

  it("has 「ダウンロード」 as the third item of the menu of a file of a saved environment, and not on a file of this machine (A-22)", async () => {
    await openStudioFiles();
    expect(await rightClickRow("a.rs")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["パスのコピー", "相対パスをコピー", "ダウンロード", "差分を表示", "移動・名前の変更", "削除"]);
    expect(await count('.menu[role="menu"] button svg')).toBe(6);
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    expect(await rightClickRow("a.rs")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).not.toContain("ダウンロード");
  });

  it("downloads a file from the menu with the worktree, its path and the saved environment and no place to save, and says the name of the file saved", async () => {
    await openStudioFiles();
    const download = await mock("orca_file_download", "a.rs");
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("ダウンロード");
    expect(await waitForCalls(download)).toEqual([{ path: "/work/example-app", relative: "a.rs", environment: STUDIO }]);
    await expect($(".toast")).toHaveText(expect.stringContaining("a.rs をダウンロードしました"));
    await expect($(".menu")).not.toExist();
    await expect($(CARDS)).not.toExist();
  });

  it("sends the path from the worktree of a file in an open folder", async () => {
    await openStudioFiles();
    await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
    const download = await mock("orca_file_download", "main.rs");
    expect(await rightClickRow("src/main.rs")).toBe(true);
    await pickItem("ダウンロード");
    expect(await waitForCalls(download)).toEqual([{ path: "/work/example-app", relative: "src/main.rs", environment: STUDIO }]);
  });

  it("shows nothing when the save dialog is cancelled", async () => {
    await openStudioFiles();
    const download = await mock("orca_file_download", null);
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("ダウンロード");
    await waitForCalls(download);
    await settle();
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(CARDS)).not.toExist();
  });

  it("shows the message of a download that failed, and no toast", async () => {
    await openStudioFiles();
    const download = await mock("orca_file_download", rejects("この PC にファイルを書けません: Permission denied"));
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("ダウンロード");
    await waitForCalls(download);
    await expect($(CARD)).toHaveText("この PC にファイルを書けません: Permission denied");
    await expect($(".toast")).not.toBeDisplayed();
  });

  // A-31: an HTML file opened in the browser. Rust serves the worktree and opens the address; the page sends the worktree, the path from it and the target, and shows nothing when it works.
  const withPage = () =>
    dirOf("", [
      ["site.html", true],
      ["a.rs", false],
      ["INDEX.HTML", false],
      ["page.html", false],
    ]);

  it("has 「ブラウザで開く」 as the fourth item of the menu of a file on this machine whose name ends with .html, whatever the case, before the line, and not on another file or on a folder (A-31)", async () => {
    await openFiles({ orca_files_list: withPage() });
    await waitForCount("#orca-files-tree .orca-file", 4);
    expect(await rightClickRow("page.html")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "ブラウザで開く", "移動・名前の変更", "削除"]);
    expect(await count('.menu[role="menu"] button svg')).toBe(6);
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "ブラウザで開く", "", "移動・名前の変更", "削除"]);
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    expect(await rightClickRow("INDEX.HTML")).toBe(true);
    expect((await textsOf('.menu[role="menu"] button'))[3]).toBe("ブラウザで開く");
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    expect(await rightClickRow("a.rs")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "移動・名前の変更", "削除"]);
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    // A folder whose name ends with .html is a folder.
    expect(await rightClickRow("site.html")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["新規ファイル", "新規フォルダー", "パスのコピー", "相対パスをコピー", "移動・名前の変更", "削除"]);
  });

  it("has 「ブラウザで開く」 on a file whose name ends with .htm, whatever the case, and opens it in the browser, and not on .htmx (A-31)", async () => {
    await openFiles({ orca_files_list: dirOf("", [["old.htm", false], ["OLD.HTM", false], ["a.htmx", false], ["a.rs", false]]) });
    await waitForCount("#orca-files-tree .orca-file", 4);
    const open = await mock("orca_file_open_in_browser", null);
    expect(await rightClickRow("OLD.HTM")).toBe(true);
    expect((await textsOf('.menu[role="menu"] button'))[3]).toBe("ブラウザで開く");
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    expect(await rightClickRow("a.htmx")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).not.toContain("ブラウザで開く");
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    expect(await rightClickRow("old.htm")).toBe(true);
    await pickItem("ブラウザで開く");
    expect(await waitForCalls(open)).toEqual([{ path: "/work/example-app", relative: "old.htm", environment: null }]);
    await expect($(".menu")).not.toExist();
  });

  it("opens an HTML file in the browser from the menu with the worktree, its path and the target, closes the menu and shows nothing (A-31)", async () => {
    await openFiles({ orca_files_list: withPage() });
    await waitForCount("#orca-files-tree .orca-file", 4);
    const open = await mock("orca_file_open_in_browser", null);
    expect(await rightClickRow("page.html")).toBe(true);
    await pickItem("ブラウザで開く");
    expect(await waitForCalls(open)).toEqual([{ path: "/work/example-app", relative: "page.html", environment: null }]);
    await expect($(".menu")).not.toExist();
    await settle();
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(CARDS)).not.toExist();
  });

  it("shows the message of an open in the browser that failed, and no toast (A-31)", async () => {
    await openFiles({ orca_files_list: withPage() });
    await waitForCount("#orca-files-tree .orca-file", 4);
    const open = await mock("orca_file_open_in_browser", rejects("ブラウザで開けません"));
    expect(await rightClickRow("page.html")).toBe(true);
    await pickItem("ブラウザで開く");
    await waitForCalls(open);
    await expect($(CARD)).toHaveText("ブラウザで開けません");
    await expect($(".toast")).not.toBeDisplayed();
  });

  // A-42: an HTML file opens in the preview, a frame that shows the address `orca_file_preview_url` returns. Rust makes the address and serves the file (unit tests): the mock answers a made-up one, and the spec checks what the page asks, draws and saves.
  const PREVIEW_URL = "http://127.0.0.1:12345/tok/page.html";
  const previewArgs = { path: "/work/example-app", relative: "page.html", environment: null };
  const html = (content: string) => text(content, "sig-1", "html");
  const frameOf = () =>
    browser.execute(() => {
      const frame = document.querySelector<HTMLIFrameElement>(".orca-edit-preview iframe");
      return frame === null ? null : { src: frame.getAttribute("src"), sandbox: frame.getAttribute("sandbox") };
    });
  // Opens page.html (or `name`) with `content`, with `orca_file_preview_url` answering the made-up address, and waits for the frame.
  async function openPage(content = "<h1>見出し</h1>\n", name = "page.html", fixtures: Record<string, unknown> = {}) {
    await openFiles({ orca_files_list: withPage(), ...fixtures });
    await waitForCount("#orca-files-tree .orca-file", 4);
    const url = await mock("orca_file_preview_url", PREVIEW_URL);
    await mock("orca_file_read", html(content));
    await doublePress(name);
    await waitForCount(".orca-edit-preview iframe", 1);
    return url;
  }

  it("opens an HTML file in the preview, with the source and preview buttons and the frame of the address, its sandbox letting no top navigation through (A-42)", async () => {
    const url = await openPage();
    expect(await frameOf()).toEqual({ src: PREVIEW_URL, sandbox: "allow-scripts" });
    expect(await callsOf(url)).toEqual([previewArgs]);
    await expect($(".orca-edit-preview")).toBeDisplayed();
    await expect($(".orca-edit-body")).not.toBeDisplayed();
    await expect(modeButton("プレビュー")).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "false");
    await expect(modeButton("リッチ")).not.toBeDisplayed();
    await expect(modeButton("再読み込み")).toBeDisplayed();
    // The text stays in the editor for the source.
    await waitForText("<h1>見出し</h1>\n");
  });

  it("opens a file whose name ends with .html in capitals in the preview too (A-42)", async () => {
    const url = await openPage("<p>a</p>", "INDEX.HTML");
    expect(await callsOf(url)).toEqual([{ ...previewArgs, relative: "INDEX.HTML" }]);
    await expect(modeButton("プレビュー")).toHaveAttribute("aria-pressed", "true");
  });

  it("switches an HTML file to its source and back to the preview with the buttons, and asks for the address again for the preview (A-42)", async () => {
    const url = await openPage();
    await modeButton("ソース").click();
    await expect($(".orca-edit-body")).toBeDisplayed();
    await expect($(".orca-edit-preview")).not.toBeDisplayed();
    await waitForText("<h1>見出し</h1>\n");
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton("プレビュー")).toHaveAttribute("aria-pressed", "false");
    await expect(modeButton("再読み込み")).not.toBeDisplayed();
    expect(await count(".orca-edit-preview iframe")).toBe(0);
    expect(await callsOf(url)).toEqual([previewArgs]);
    await modeButton("プレビュー").click();
    await waitForCount(".orca-edit-preview iframe", 1);
    expect(await callsOf(url)).toEqual([previewArgs, previewArgs]);
    await expect(modeButton("プレビュー")).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton("再読み込み")).toBeDisplayed();
  });

  it("makes a new frame and asks for the address again with the reload button of the preview (A-42)", async () => {
    const url = await openPage();
    await browser.execute(() => {
      (document.querySelector(".orca-edit-preview iframe") as HTMLIFrameElement & { old?: boolean }).old = true;
    });
    await modeButton("再読み込み").click();
    await waitForCalls(url, 2);
    await browser.waitUntil(() => browser.execute(() => (document.querySelector(".orca-edit-preview iframe") as HTMLIFrameElement & { old?: boolean }).old !== true), { timeoutMsg: "the frame was not made again" });
    expect(await count(".orca-edit-preview iframe")).toBe(1);
    expect(await frameOf()).toEqual({ src: PREVIEW_URL, sandbox: "allow-scripts" });
  });

  it("saves the typing that waits before it asks for the address of the preview (A-42)", async () => {
    const url = await openPage("<h1>見出し</h1>\n", "page.html", { editor_settings: { autosaveMs: 60000 } });
    await modeButton("ソース").click();
    const write = await mock("orca_file_write", holds);
    await mock(url, PREVIEW_URL);
    await type("<p>追記</p>\n");
    await waitForText("<h1>見出し</h1>\n<p>追記</p>\n");
    expect(await callsOf(write)).toEqual([]);
    await modeButton("プレビュー").click();
    const [call] = (await waitForCalls(write)) as { content: string }[];
    expect(call.content).toBe("<h1>見出し</h1>\n<p>追記</p>\n");
    await settle();
    expect(await callsOf(url)).toEqual([]);
    expect(await count(".orca-edit-preview iframe")).toBe(0);
    await release(write, saved("sig-2"));
    expect(await waitForCalls(url)).toEqual([previewArgs]);
    await waitForCount(".orca-edit-preview iframe", 1);
  });

  it("shows the message of an address that failed on a card and shows the source (A-42)", async () => {
    await openFiles({ orca_files_list: withPage() });
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_file_preview_url", rejects("プレビューを開けません"));
    await mock("orca_file_read", html("<h1>a</h1>\n"));
    await doublePress("page.html");
    await expect($(CARD)).toHaveText("プレビューを開けません");
    await expect($(CONTENT)).toBeDisplayed();
    await waitForText("<h1>a</h1>\n");
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton("再読み込み")).not.toBeDisplayed();
    expect(await count(".orca-edit-preview iframe")).toBe(0);
  });

  it("keeps the source when the save that comes first does not go through, and does not ask for the address (A-42)", async () => {
    const url = await openPage();
    await modeButton("ソース").click();
    const write = await mock("orca_file_write", { state: "changed", signature: "sig-1" } satisfies OrcaSaved);
    await type("<p>追記</p>\n");
    await waitForCalls(write);
    await expect(stateText()).toHaveText("ディスクのファイルが変わっています");
    // The record of the address is cleared, so that only a call after the failed save would show.
    await mock(url, PREVIEW_URL);
    await modeButton("プレビュー").click();
    await browser.waitUntil(() => $(".orca-edit-body").isDisplayed(), { timeoutMsg: "the source did not come back" });
    await expect($(".orca-edit-preview")).not.toBeDisplayed();
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton("プレビュー")).toHaveAttribute("aria-pressed", "false");
    await expect(modeButton("再読み込み")).not.toBeDisplayed();
    expect(await count(".orca-edit-preview iframe")).toBe(0);
    expect(await callsOf(url)).toEqual([]);
  });

  it("shows no preview button and no reload button for a file that is not HTML (A-42)", async () => {
    await openFiles();
    await openFileWith(text("fn main() {}\n", "sig-1", "rust"));
    await expect(modeButton("プレビュー")).not.toBeDisplayed();
    await expect(modeButton("再読み込み")).not.toBeDisplayed();
    await expect($(".orca-edit-preview")).not.toBeDisplayed();
    expect(await count(".orca-edit-preview iframe")).toBe(0);
  });

  // A-24: the diff tab. Rust compares the two texts (`orca_file_diff`): the rows of both views and the blocks of changes; the page draws them and colors the text.
  const row_ = (kind: OrcaDiffRow["kind"], old: number | null, nw: number | null): OrcaDiffRow => ({ kind, old, new: nw });
  const diffOfA = (): OrcaFileDiff => ({
    oldLines: ["fn main() {", "    old();", "}", "/* a", "b */"],
    newLines: ["fn main() {", "    new();", "    more();", "}", "/* a", "b */", "// tail"],
    side: [row_("same", 1, 1), row_("changed", 2, 2), row_("added", null, 3), row_("same", 3, 4), row_("same", 4, 5), row_("same", 5, 6), row_("added", null, 7)],
    inline: [row_("same", 1, 1), row_("removed", 2, null), row_("added", null, 2), row_("added", null, 3), row_("same", 3, 4), row_("same", 4, 5), row_("same", 5, 6), row_("added", null, 7)],
    changes: [
      { side: 1, inline: 1 },
      { side: 6, inline: 7 },
    ],
    language: "rust",
    highlight: "rust",
  });
  // 200 rows, with a change at the second row and another at the 150th, so that the rows scroll.
  const many = (): OrcaFileDiff => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`);
    const side = lines.map((_, i) => row_(i === 1 || i === 149 ? "changed" : "same", i + 1, i + 1));
    return { oldLines: lines, newLines: lines.map((l, i) => (i === 1 || i === 149 ? `${l} new` : l)), side, inline: side.flatMap((r) => (r.kind === "changed" ? [row_("removed", r.old, null), row_("added", null, r.new)] : [r])), changes: [{ side: 1, inline: 1 }, { side: 149, inline: 150 }], language: "plaintext", highlight: null };
  };
  const diffRows = () => count(".orca-diff-rows .odf-row");
  const diffButton = (label: string) => $(`.orca-diff [aria-label="${label}"]`);
  const diffCell = (row: number, cell: string) => browser.execute((r, c) => document.querySelectorAll(".orca-diff-rows .odf-row")[r].querySelector(c)!.textContent, row, cell);
  async function openDiffOf(relative = "a.rs", value: unknown = diffOfA()) {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const diff = await mock("orca_file_diff", value);
    expect(await rightClickRow(relative)).toBe(true);
    await pickItem("差分を表示");
    if ((value as { highlight?: string | null }).highlight) await waitForColors();
    return diff;
  }

  it("has the split and the window in the menu of the tab of a diff, and in that of a Claude session, with no copy of a path (A-17, A-46)", async () => {
    await openDiffOf();
    await rightClickTab("diff:1");
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["右に分割", "下に分割", "別ウィンドウで開く"]);
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    await rightClickTab(claude);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["右に分割", "下に分割", "別ウィンドウで開く"]);
  });


  // A-46: a diff tab in a window of its own. The window reads the difference again from the conditions it is given; the tab stays in the memory of the screen, out of the panes.
  const diffWindow = popoutTab("diff:1", "", "a.rs", { label: "", content: { kind: "diff", path: "/work/example-app", relative: "a.rs", commit: null } });
  const away = async () => ((await callsOf("orca_panes")).at(-1) as { away: string[] }).away;
  const awayIs = (want: string[]) => browser.waitUntil(async () => JSON.stringify(await away()) === JSON.stringify(want), { timeoutMsg: `the tabs in a window never became ${want.join()}` });

  it("opens the diff of a file in a window with its worktree, its file and no commit, and the tab leaves the panes (A-46)", async () => {
    await openDiffOf();
    await rightClickTab("diff:1");
    await pickItem("別ウィンドウで開く");
    expect(await waitForCalls("orca_popout_open")).toEqual([{ tab: diffWindow }]);
    await awayIs(["diff:1"]);
    expect(await tabTitles()).toEqual(["Write the docs"]);
    await expect($(".orca-diff")).not.toBeDisplayed();
  });

  it("closes the diff, and ends its window, when the owner presses the red button of the window, and puts it back in its pane when the owner presses the button of the right end (A-46)", async () => {
    await openDiffOf();
    await rightClickTab("diff:1");
    await pickItem("別ウィンドウで開く");
    await awayIs(["diff:1"]);
    await sendPopout({ kind: "restore", tab: "diff:1" });
    expect(await waitForCalls("orca_popout_end")).toEqual([{ tab: "diff:1" }]);
    await awayIs([]);
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
    await rightClickTab("diff:1");
    await pickItem("別ウィンドウで開く");
    await awayIs(["diff:1"]);
    await sendPopout({ kind: "close", tab: "diff:1" });
    await browser.waitUntil(async () => (await callsOf("orca_popout_end")).length >= 2, { timeoutMsg: "the window never ended" });
    expect(await callsOf("orca_popout_end")).toEqual([{ tab: "diff:1" }, { tab: "diff:1" }]);
    expect(await tabTitles()).toEqual(["Write the docs"]);
    await awayIs([]);
  });

  it("opens the diff of a file from the menu of its row with the worktree, its path and the target, as a tab that is selected (A-24)", async () => {
    const diff = await openDiffOf();
    expect(await waitForCalls(diff)).toEqual([{ path: "/work/example-app", relative: "a.rs", environment: null }]);
    await expect($(".menu")).not.toExist();
    await expect(tabOf("diff:1")).toBeDisplayed();
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
    await expect(tabOf("diff:1").$(".orca-tab-btn")).toHaveAttribute("aria-selected", "true");
    await expect($(".orca-diff .orca-edit-path")).toHaveText("a.rs");
    await expect($(".orca-diff-count")).toHaveText("変更 2 件");
    expect(await diffRows()).toBe(7);
    await expect($(CARDS)).not.toExist();
  });

  it("draws HEAD on the left, the working tree on the right and the number of each line at the left end of its column, with a blank where a side has no line (A-24)", async () => {
    await openDiffOf();
    await waitForCount(".orca-diff-rows .odf-row", 7);
    await expect($(".orca-diff-rows")).toHaveAttribute("data-view", "side");
    expect(await diffCell(1, ".old")).toBe("    old();");
    expect(await diffCell(1, ".new")).toBe("    new();");
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(2) .odf-num")).toEqual(["2", "2"]);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(3) .odf-num")).toEqual(["", "3"]);
    expect(await diffCell(2, ".old")).toBe("");
    expect(await diffCell(2, ".new")).toBe("    more();");
    const edges = await browser.execute(() => {
      const row = document.querySelectorAll(".orca-diff-rows .odf-row")[1];
      const left = (c: string) => row.querySelector(c)!.getBoundingClientRect().left;
      return { oldFirst: left(".odf-num") <= left(".old"), newFirst: left(".old + .odf-num") <= left(".new"), rightOfOld: left(".old + .odf-num") >= row.querySelector(".old")!.getBoundingClientRect().right - 1 };
    });
    expect(edges).toEqual({ oldFirst: true, newFirst: true, rightOfOld: true });
    const kinds = await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-diff-rows .odf-row")].map((r) => r.dataset.kind));
    expect(kinds).toEqual(["same", "changed", "added", "same", "same", "same", "added"]);
    const colors = await browser.execute(() => {
      const bg = (row: number, cell: string) => getComputedStyle(document.querySelectorAll(".orca-diff-rows .odf-row")[row].querySelector(cell)!).backgroundColor;
      return { removed: bg(1, ".old"), added: bg(1, ".new"), blank: bg(2, ".old"), added2: bg(2, ".new"), same: bg(0, ".old") };
    });
    expect(colors.removed).toBe("rgb(255, 235, 233)");
    expect(colors.added).toBe("rgb(218, 251, 225)");
    expect(colors.added2).toBe(colors.added);
    expect(colors.blank).toBe("rgb(246, 248, 250)");
    expect(colors.same).toBe("rgba(0, 0, 0, 0)");
  });

  it("colors the text by the language, a token of several lines on each of its lines (A-24)", async () => {
    await openDiffOf();
    await waitForCount(".orca-diff-rows .odf-row", 7);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(1) .old .hljs-keyword")).toEqual(["fn"]);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(1) .new .hljs-keyword")).toEqual(["fn"]);
    // The block comment starts on one line and ends on the next: both are comments.
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(5) .old .hljs-comment")).toEqual(["/* a"]);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(6) .old .hljs-comment")).toEqual(["b */"]);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(7) .new .hljs-comment")).toEqual(["// tail"]);
  });

  it("draws the text plain and escaped for a language with no grammar (A-24)", async () => {
    const plain: OrcaFileDiff = { ...diffOfA(), oldLines: ["<b>x</b> &amp;"], newLines: ["<b>y</b>"], side: [row_("changed", 1, 1)], inline: [row_("removed", 1, null), row_("added", null, 1)], changes: [{ side: 0, inline: 0 }], language: "zig", highlight: null };
    await openDiffOf("a.rs", plain);
    await waitForCount(".orca-diff-rows .odf-row", 1);
    expect(await diffCell(0, ".old")).toBe("<b>x</b> &amp;");
    expect(await count(".orca-diff-rows b")).toBe(0);
    expect(await count(".orca-diff-rows [class^='hljs-']")).toBe(0);
  });

  it("switches to one column with the marks and two columns of numbers, and back, with the button of the tab (A-24)", async () => {
    await openDiffOf();
    await waitForCount(".orca-diff-rows .odf-row", 7);
    await expect(diffButton("1 列で表示")).toHaveAttribute("aria-pressed", "false");
    await diffButton("1 列で表示").click();
    await waitForCount(".orca-diff-rows .odf-row", 8);
    await expect($(".orca-diff-rows")).toHaveAttribute("data-view", "inline");
    await expect(diffButton("左右に並べて表示")).toHaveAttribute("aria-pressed", "true");
    expect(await textsOf(".orca-diff-rows .odf-mark")).toEqual(["", "−", "+", "+", "", "", "", "+"]);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(2) .odf-num")).toEqual(["2", ""]);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(3) .odf-num")).toEqual(["", "2"]);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(2) .odf-code")).toEqual(["old();"]);
    expect(await textsOf(".orca-diff-rows .odf-row:nth-child(3) .odf-code")).toEqual(["new();"]);
    const colors = await browser.execute(() => {
      const bg = (row: number) => getComputedStyle(document.querySelectorAll(".orca-diff-rows .odf-row")[row].querySelector(".odf-code")!).backgroundColor;
      return [bg(1), bg(2), bg(0)];
    });
    expect(colors).toEqual(["rgb(255, 235, 233)", "rgb(218, 251, 225)", "rgba(0, 0, 0, 0)"]);
    expect(await count(".orca-diff-rows .odf-row:nth-child(2) .hljs-keyword, .orca-diff-rows .odf-row:nth-child(1) .hljs-keyword")).toBe(1);
    expect(await callsOf("orca_file_diff")).toHaveLength(1);
    await diffButton("左右に並べて表示").click();
    await waitForCount(".orca-diff-rows .odf-row", 7);
    await expect($(".orca-diff-rows")).toHaveAttribute("data-view", "side");
  });

  it("goes to the previous and the next block of changes, and counts them (A-24)", async () => {
    await openDiffOf("a.rs", many());
    await waitForCount(".orca-diff-rows .odf-row", 200);
    await expect($(".orca-diff-count")).toHaveText("変更 2 件");
    const view = () => browser.execute(() => {
      const box = document.querySelector(".orca-diff-rows")!.getBoundingClientRect();
      const r = document.querySelectorAll(".orca-diff-rows .odf-row")[149].getBoundingClientRect();
      return { top: document.querySelector(".orca-diff-rows")!.scrollTop, visible: r.top >= box.top && r.bottom <= box.bottom };
    });
    await expect(diffButton("前の変更")).toBeDisabled();
    await expect(diffButton("次の変更")).toBeEnabled();
    expect((await view()).visible).toBe(false);
    await diffButton("次の変更").click();
    await browser.waitUntil(async () => (await view()).visible, { timeoutMsg: "the second change never came into view" });
    await expect(diffButton("次の変更")).toBeDisabled();
    await expect(diffButton("前の変更")).toBeEnabled();
    await diffButton("前の変更").click();
    await browser.waitUntil(async () => !(await view()).visible, { timeoutMsg: "the first change never came back" });
    await expect(diffButton("前の変更")).toBeDisabled();
  });

  it("draws a tab that is out of the page in the view chosen when it is put back, at the block last moved to (A-24)", async () => {
    await openDiffOf("a.rs", many());
    await waitForCount(".orca-diff-rows .odf-row", 200);
    await diffButton("次の変更").click();
    await expect(diffButton("次の変更")).toBeDisabled();
    expect(await rightClickRow("b.log")).toBe(true);
    await pickItem("差分を表示");
    await expect(tabOf("diff:2")).toBeDisplayed();
    await waitForCount(".orca-diff-rows .odf-row", 200);
    await diffButton("1 列で表示").click();
    await waitForCount(".orca-diff-rows .odf-row", 202);
    await tabOf("diff:1").$(".orca-tab-btn").click();
    await expect($(".orca-diff-rows")).toHaveAttribute("data-view", "inline");
    await waitForCount(".orca-diff-rows .odf-row", 202);
    await expect(diffButton("左右に並べて表示")).toHaveAttribute("aria-pressed", "true");
    await expect(diffButton("次の変更")).toBeDisabled();
    // The second block (the 151st row of one column) is in view, not the pixel place of the other view.
    const visible = () => browser.execute(() => {
      const box = document.querySelector(".orca-diff-rows")!.getBoundingClientRect();
      const r = document.querySelectorAll(".orca-diff-rows .odf-row")[150].getBoundingClientRect();
      return r.top >= box.top && r.bottom <= box.bottom;
    });
    await browser.waitUntil(visible, { timeoutMsg: "the second change was not in view after the tab was put back" });
  });

  it("says there is no change for a file with none, and the buttons of the changes are off (A-24)", async () => {
    const none: OrcaFileDiff = { ...diffOfA(), oldLines: ["a"], newLines: ["a"], side: [row_("same", 1, 1)], inline: [row_("same", 1, 1)], changes: [] };
    await openDiffOf("a.rs", none);
    await expect($(".orca-diff-count")).toHaveText("変更はありません");
    await expect(diffButton("前の変更")).toBeDisabled();
    await expect(diffButton("次の変更")).toBeDisabled();
  });

  it("shows the reason Rust gives on a card in place of the diff (A-24)", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const diff = await mock("orca_file_diff", rejects("バイナリのファイルの差分は表示できません"));
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("差分を表示");
    await waitForCalls(diff);
    await waitForCard("バイナリのファイルの差分は表示できません");
    await expect($(".orca-diff-rows")).not.toBeDisplayed();
    await expect($(".orca-diff-count")).toHaveText("");
    await expect(diffButton("1 列で表示")).toBeDisabled();
    await expect(diffButton("次の変更")).toBeDisabled();
    // The reload button reads again, and draws the diff when it can: the card goes with the failure.
    await mock("orca_file_diff", diffOfA());
    await diffButton("読み直す").click();
    await waitForCount(".orca-diff-rows .odf-row", 7);
    await waitForCount(CARDS, 0);
  });

  it("reads the diff again with the reload button, and selects the tab instead of opening a second one for the same file (A-24)", async () => {
    const diff = await openDiffOf();
    await waitForCount(".orca-diff-rows .odf-row", 7);
    await diffButton("読み直す").click();
    expect(await waitForCalls(diff, 2)).toHaveLength(2);
    await tabOf(claudeTab("example-app")).$(".orca-tab-btn").click();
    await expect($(".orca-diff")).not.toExist();
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("差分を表示");
    await browser.waitUntil(async () => (await callsOf("orca_file_diff")).length === 3, { timeoutMsg: "the diff was never read again" });
    await expect(tabOf("diff:1").$(".orca-tab-btn")).toHaveAttribute("aria-selected", "true");
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
    await expect($(".orca-diff")).toBeDisplayed();
    expect(await diffRows()).toBe(7);
  });

  it("opens the diff of another file as another tab, and closes a diff tab without asking Rust (A-24)", async () => {
    await openDiffOf();
    await waitForCount(".orca-diff-rows .odf-row", 7);
    expect(await rightClickRow("b.log")).toBe(true);
    await pickItem("差分を表示");
    await expect(tabOf("diff:2")).toBeDisplayed();
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs", "b.log"]);
    await expect($(".orca-diff .orca-edit-path")).toHaveText("b.log");
    await tabOf("diff:2").$(".orca-tab-close").click();
    await expect(tabOf("diff:2")).not.toExist();
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
  });

  it("opens the diff of a file in an open folder with its path from the worktree (A-24)", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
    const diff = await mock("orca_file_diff", diffOfA());
    expect(await rightClickRow("src/main.rs")).toBe(true);
    await pickItem("差分を表示");
    expect(await waitForCalls(diff)).toEqual([{ path: "/work/example-app", relative: "src/main.rs", environment: null }]);
    expect(await tabTitles()).toEqual(["Write the docs", "main.rs"]);
  });

  it("closes the menu of a row with Escape and writes nothing", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await stubClipboard();
    expect(await rightClickRow("b.log")).toBe(true);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    expect(await copiedTexts()).toEqual([]);
  });

  // A-25: the branch of the heading. Rust reads the branches and switches (`orca_local_branches`, `orca_remote_branches`, `orca_switch_branch`); the page draws the list, asks for the remote ones by the text, and reads the tree and the list of Orca again after a switch.
  const local = (name: string, extra: Partial<OrcaLocalBranch> = {}): OrcaLocalBranch => ({ name, current: false, inUse: false, ...extra });
  const remote = (name: string): OrcaRemoteBranch => ({ name, localName: name.replace(/^origin\//, "") });
  // feat/a is checked out in the worktree, main in another one.
  const branchFixtures = (extra: Record<string, unknown> = {}) => ({
    orca_local_branches: [local("feat/a", { current: true }), local("main", { inUse: true }), local("feat/c")],
    orca_remote_branches: [remote("origin/feat/a"), remote("origin/feat/d")],
    orca_switch_branch: { branch: "feat/c", warning: null },
    ...extra,
  });
  const branchButton = () => $("#orca-files-title .orca-branch-btn");
  // The rows the filter leaves in view: it hides the others and keeps them in the page.
  const shownRows = (selector = ".orca-dest-pop .orca-branch-row") =>
    browser.execute((s) => [...document.querySelectorAll<HTMLElement>(s)].filter((e) => !e.hidden).map((e) => e.textContent?.trim() ?? ""), selector);
  const branchRows = () => shownRows();
  const branchPick = (kind: string, name: string) => $(`.orca-dest-pop .orca-branch-row[data-kind="${kind}"][data-name="${name}"]`);
  const branchStates = () => browser.execute(() => [...document.querySelectorAll<HTMLButtonElement>(".orca-dest-pop .orca-branch-row")].map((b) => [b.dataset.kind, b.dataset.name, b.getAttribute("aria-current"), b.disabled]));
  // The file pane open on example-app and the list of branches opened under the button of the heading.
  async function openBranches(fixtures: Record<string, unknown> = {}) {
    await openFiles(branchFixtures(fixtures));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await branchButton().click();
    await expect($('.orca-dest-pop[role="dialog"]')).toBeDisplayed();
  }
  // What Orca lists once example-app is on feat/c.
  const onFeatC = () => orcaOverview([orcaRow("example-app", "feat/c", "Write the docs", { minutes: 2 }), ...sample().slice(1)], [orcaWorktree("example-app", "feat/c"), orcaWorktree("example-api", "main")]);

  it("makes the branch of the heading a button that opens the list right under it, with the local and the remote branches, the one the worktree is on marked and the one another worktree has disabled (A-25)", async () => {
    await openBranches();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
    await expect(branchButton()).toHaveText("feat/a");
    await expect(branchButton()).toHaveAttribute("aria-expanded", "true");
    expect(await callsOf("orca_local_branches")).toEqual([{ path: "/work/example-app", environment: null }]);
    expect(await waitForCalls("orca_remote_branches")).toEqual([{ path: "/work/example-app", repo: "proj_example-app", query: "", environment: null }]);
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    expect(await textsOf(".orca-dest-pop .orca-dest-name")).toEqual(["ローカル", "リモート"]);
    expect(await branchRows()).toEqual(["feat/a", "main", "feat/c", "origin/feat/a", "origin/feat/d"]);
    expect(await branchStates()).toEqual([
      ["local", "feat/a", "true", false],
      ["local", "main", "false", true],
      ["local", "feat/c", "false", false],
      ["remote", "origin/feat/a", "false", false],
      ["remote", "origin/feat/d", "false", false],
    ]);
    expect(await count(".orca-dest-pop .orca-branch-mark")).toBe(1);
    expect(await count('.orca-dest-pop .orca-branch-row[data-name="feat/a"] .orca-branch-mark')).toBe(1);
    const look = await browser.execute(() => {
      const r = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const opacity = (name: string) => getComputedStyle(document.querySelector(`.orca-dest-pop .orca-branch-row[data-name="${name}"]`)!).opacity;
      return { under: r(".orca-dest-pop").top >= r(".orca-branch-btn").bottom, inFiles: r(".orca-dest-pop").top < r("#orca-files").bottom, used: opacity("main"), free: opacity("feat/c") };
    });
    expect(look).toEqual({ under: true, inFiles: true, used: "0.45", free: "1" });
    // The tree stays in view under the list.
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
    expect(await callsOf("orca_switch_branch")).toEqual([]);
  });

  // Remote branches as Orca lists them: origin/r1 to origin/r{n}.
  const remotes = (n: number) => Array.from({ length: n }, (_, i) => remote(`origin/r${i + 1}`));
  const remoteShown = () => shownRows('.orca-dest-pop .orca-branch-row[data-kind="remote"]');
  const waitRemoteShown = (names: string[]) =>
    browser.waitUntil(async () => JSON.stringify(await remoteShown()) === JSON.stringify(names), { timeoutMsg: `the remote rows never became ${names.join(", ")}` });
  const moreButton = () => $(".orca-dest-more-btn");

  it("draws the headings as a sticky band with an icon and the count, and shows the first five remote branches with a button for the rest that opens and folds them (A-25)", async () => {
    await openBranches({ orca_remote_branches: remotes(7) });
    await waitForCount(".orca-dest-pop .orca-branch-row", 10);
    expect(await textsOf(".orca-dest-pop .orca-dest-name")).toEqual(["ローカル", "リモート"]);
    expect(await textsOf(".orca-dest-pop .orca-dest-count")).toEqual(["3", "7"]);
    expect(await count(".orca-dest-pop .orca-dest-sec .orca-dest-icon svg")).toBe(2);
    const band = await browser.execute(() => {
      const s = getComputedStyle(document.querySelector(".orca-dest-pop .orca-dest-sec")!);
      return { position: s.position, size: s.fontSize, weight: s.fontWeight };
    });
    expect(band).toEqual({ position: "sticky", size: "13px", weight: "700" });
    expect(await remoteShown()).toEqual(["origin/r1", "origin/r2", "origin/r3", "origin/r4", "origin/r5"]);
    await expect(moreButton()).toBeDisplayed();
    await expect(moreButton()).toHaveText("ほか 2 件を表示");
    await expect(moreButton()).toHaveAttribute("aria-expanded", "false");
    // The button is not a row of branches.
    expect(await count(".orca-dest-pop .orca-branch-row .orca-dest-more-btn")).toBe(0);
    await moreButton().click();
    await expect($('.orca-dest-pop[role="dialog"]')).toBeDisplayed();
    expect(await remoteShown()).toEqual(remotes(7).map((r) => r.name));
    await expect(moreButton()).toHaveText("たたむ");
    await expect(moreButton()).toHaveAttribute("aria-expanded", "true");
    await moreButton().click();
    expect(await remoteShown()).toEqual(["origin/r1", "origin/r2", "origin/r3", "origin/r4", "origin/r5"]);
    await expect(moreButton()).toHaveText("ほか 2 件を表示");
    await expect(moreButton()).toHaveAttribute("aria-expanded", "false");
    expect(await callsOf("orca_switch_branch")).toEqual([]);
  });

  it("shows every match with no button while the filter has text, counts the matches, and folds the remote branches again when the text is cleared (A-25)", async () => {
    await openBranches({ orca_remote_branches: remotes(7) });
    await waitForCount(".orca-dest-pop .orca-branch-row", 10);
    await moreButton().click();
    await waitRemoteShown(remotes(7).map((r) => r.name));
    const input = $('.orca-dest-pop input[aria-label="ブランチを絞り込む"]');
    await input.setValue("origin");
    await waitRemoteShown(remotes(7).map((r) => r.name));
    await expect(moreButton()).not.toBeDisplayed();
    expect(await textsOf(".orca-dest-pop .orca-dest-count")).toEqual(["0", "7"]);
    await input.setValue("r6");
    await waitRemoteShown(["origin/r6"]);
    await expect(moreButton()).not.toBeDisplayed();
    expect(await textsOf(".orca-dest-pop .orca-dest-count")).toEqual(["0", "1"]);
    await input.setValue("");
    await waitRemoteShown(["origin/r1", "origin/r2", "origin/r3", "origin/r4", "origin/r5"]);
    await expect(moreButton()).toBeDisplayed();
    await expect(moreButton()).toHaveText("ほか 2 件を表示");
    await expect(moreButton()).toHaveAttribute("aria-expanded", "false");
    expect(await textsOf(".orca-dest-pop .orca-dest-count")).toEqual(["3", "7"]);
  });

  it("shows five remote branches or fewer with no line and no button (A-25)", async () => {
    await openBranches({ orca_remote_branches: remotes(5) });
    await waitForCount(".orca-dest-pop .orca-branch-row", 8);
    expect(await remoteShown()).toEqual(remotes(5).map((r) => r.name));
    expect(await textsOf(".orca-dest-pop .orca-dest-count")).toEqual(["3", "5"]);
    await expect($(".orca-dest-more")).not.toBeDisplayed();
    await expect(moreButton()).not.toBeDisplayed();
  });

  it("narrows the local branches by the filter at once, and asks for the remote ones once after the typing stops (A-25)", async () => {
    await openBranches();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    const search = await mock("orca_remote_branches", [remote("origin/feat/d")]);
    await $('.orca-dest-pop input[aria-label="ブランチを絞り込む"]').setValue("feat");
    expect(await shownRows('.orca-dest-pop .orca-branch-row[data-kind="local"]')).toEqual(["feat/a", "feat/c"]);
    // The rows are hidden, not made again.
    expect(await count(".orca-dest-pop .orca-branch-row")).toBe(5);
    await browser.waitUntil(async () => (await callsOf(search)).length > 0, { timeoutMsg: "the remote branches were never asked for" });
    await browser.pause(500);
    expect(await callsOf(search)).toEqual([{ path: "/work/example-app", repo: "proj_example-app", query: "feat", environment: null }]);
    expect(await branchRows()).toEqual(["feat/a", "feat/c", "origin/feat/d"]);
    await $('.orca-dest-pop input[aria-label="ブランチを絞り込む"]').setValue("zzz");
    await waitForCount(".orca-dest-pop .empty:not([hidden])", 2);
    expect(await shownRows(".orca-dest-pop .empty")).toEqual(["該当するブランチがありません", "該当するブランチがありません"]);
    expect(await branchRows()).toEqual([]);
    await browser.waitUntil(async () => ((await callsOf(search)).at(-1) as { query: string } | undefined)?.query === "zzz", { timeoutMsg: "the new text was never asked for" });
  });

  it("asks for the remote branches of the last text once the one in flight is answered, and not while it is (A-25)", async () => {
    await openBranches();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    const search = await mock("orca_remote_branches", holds);
    const input = $('.orca-dest-pop input[aria-label="ブランチを絞り込む"]');
    await input.setValue("f");
    await waitForCalls(search);
    // Typed while the first is waiting: nothing more is sent until it is answered.
    await input.setValue("fe");
    await browser.pause(600);
    await input.setValue("fea");
    await browser.pause(600);
    expect((await callsOf(search)).map((c) => (c as { query: string }).query)).toEqual(["f"]);
    await release(search, [remote("origin/feat/d")]);
    expect(((await waitForCalls(search, 2)).at(-1) as { query: string }).query).toBe("fea");
    await release(search, [remote("origin/feat/d")]);
    await browser.waitUntil(async () => (await branchRows()).includes("origin/feat/d"), { timeoutMsg: "the answer was never drawn" });
    await browser.pause(300);
    expect(await callsOf(search)).toHaveLength(2);
  });

  it("switches to a local branch with the worktree, the kind and the name, then reads the tree and the list of Orca again and keeps the open files (A-25)", async () => {
    await openFiles(branchFixtures());
    await openA();
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    const files = await mock("orca_files_list", root());
    const overview = await mock("orca_overview", onFeatC());
    await branchPick("local", "feat/c").click();
    expect(await waitForCalls("orca_switch_branch")).toEqual([{ path: "/work/example-app", kind: "local", name: "feat/c", environment: null }]);
    await expect($(".orca-dest-pop")).not.toExist();
    await waitForCalls(overview);
    expect(await waitForCalls(files)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/c");
    await expect(branchButton()).toHaveText("feat/c");
    // The open file stays: its tab, and its text.
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
    await expect(tabOf("file:1").$(".orca-tab-btn")).toHaveAttribute("aria-selected", "true");
    await waitForText("fn main() {}\n");
    await expect($(CARDS)).not.toExist();
  });

  it("makes the git branch the button when Orca's name of the worktree differs from it, and shows the new branch after a switch (A-25)", async () => {
    // A worktree made with a name keeps that name as `displayName` after a switch; the button follows the git branch.
    const named = (gitBranch: string) =>
      orcaOverview([orcaRow("example-app", "fix-login", "Write the docs", { minutes: 2 }), ...sample().slice(1)], [orcaWorktree("example-app", "fix-login", { gitBranch }), orcaWorktree("example-api", "main")]);
    await openFiles(branchFixtures(), named("feat/a"));
    await expect($("#orca-files-title")).toHaveText("example-app ・ fix-login ・ feat/a");
    await expect(branchButton()).toHaveText("feat/a");
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    await mock("orca_overview", named("feat/c"));
    await branchPick("local", "feat/c").click();
    expect(await waitForCalls("orca_switch_branch")).toEqual([{ path: "/work/example-app", kind: "local", name: "feat/c", environment: null }]);
    await expect(branchButton()).toHaveText("feat/c");
    await expect($("#orca-files-title")).toHaveText("example-app ・ fix-login ・ feat/c");
  });

  it("leaves the heading as text for a worktree on no git branch (A-25)", async () => {
    await openFiles(branchFixtures(), orcaOverview(sample(), [orcaWorktree("example-app", "feat/a", { gitBranch: "" }), orcaWorktree("example-api", "main")]));
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
    expect(await count("#orca-files-title button")).toBe(0);
    expect(await callsOf("orca_local_branches")).toEqual([]);
  });

  it("keeps the branch button in a narrow heading and cuts its text with an ellipsis, so that it can still be pressed (A-25)", async () => {
    const longBranch = "feat/a-very-long-branch-name-of-forty-characters";
    const named = orcaOverview(
      [orcaRow("example-app", "fix-login", "Write the docs", { minutes: 2 }), ...sample().slice(1)],
      [orcaWorktree("example-app", "fix-login", { gitBranch: longBranch }), orcaWorktree("example-api", "main")],
    );
    await openFiles(branchFixtures({ orca_local_branches: [local(longBranch, { current: true }), local("main", { inUse: true })] }), named);
    await expect(branchButton()).toHaveText(longBranch);
    await browser.execute(() => {
      document.getElementById("orca-files")!.style.width = "150px";
    });
    const look = await browser.execute(() => {
      const button = document.querySelector<HTMLElement>(".orca-branch-btn")!;
      const title = document.getElementById("orca-files-title")!.getBoundingClientRect();
      const r = button.getBoundingClientRect();
      return { shown: r.width > 0 && r.left >= title.left - 1 && r.right <= title.right + 1, cut: button.scrollWidth > button.clientWidth, ellipsis: getComputedStyle(button).textOverflow };
    });
    expect(look).toEqual({ shown: true, cut: true, ellipsis: "ellipsis" });
    await branchButton().click();
    await expect($('.orca-dest-pop[role="dialog"]')).toBeDisplayed();
    expect(await waitForCalls("orca_local_branches")).toEqual([{ path: "/work/example-app", environment: null }]);
  });

  // The git worktrees of example-app (`orca_git_worktrees`): its own folder, which Orca lists, and one under `.claude/worktrees/` that only git has.
  const gitWorktree = (path: string, gitBranch: string, gitOnly: boolean): OrcaGitWorktree => ({ path, name: path.split("/").at(-1) ?? "", gitBranch, gitOnly });
  const GIT_ONLY = "/work/example-app/.claude/worktrees/work";
  const gitWorktrees = () => [gitWorktree("/work/example-app", "feat/a", false), gitWorktree(GIT_ONLY, "feat/w", true)];
  const worktreeRows = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>('.orca-dest-pop .orca-branch-row[data-kind="worktree"]')].map((b) => [
        b.dataset.name,
        b.querySelector(".orca-wt-branch")?.textContent ?? null,
        b.querySelector(".orca-wt-git")?.textContent ?? null,
        b.getAttribute("aria-current"),
        b.querySelector(".orca-branch-mark") !== null,
      ]),
    );
  const worktreePick = (name: string) => $(`.orca-dest-pop .orca-branch-row[data-kind="worktree"][data-name="${name}"]`);

  it("puts the git worktrees of the project at the top of the list, with the branch of each, the mark git on the one Orca's list lacks and the check on the one the pane shows (A-25)", async () => {
    await openBranches({ orca_git_worktrees: gitWorktrees() });
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    expect(await callsOf("orca_git_worktrees")).toEqual([{ repo: "proj_example-app", environment: null }]);
    expect(await textsOf(".orca-dest-pop .orca-dest-name")).toEqual(["worktree", "ローカル", "リモート"]);
    expect(await textsOf(".orca-dest-pop .orca-dest-count")).toEqual(["2", "3", "2"]);
    expect(await worktreeRows()).toEqual([
      ["example-app", "feat/a", null, "true", true],
      ["work", "feat/w", "git", "false", false],
    ]);
    // The section is the first in the list, and the heading stays as it was.
    expect(await browser.execute(() => document.querySelector(".orca-dest-pop .orca-dest-section")?.querySelector(".orca-dest-name")?.textContent)).toBe("worktree");
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
    // The filter narrows the worktrees by the folder and the branch.
    await $(".orca-dest-pop input").setValue("feat/w");
    await browser.waitUntil(async () => JSON.stringify(await shownRows('.orca-dest-pop .orca-branch-row[data-kind="worktree"]')) === JSON.stringify(["workfeat/wgit"]), { timeoutMsg: "the worktree rows were never narrowed" });
    expect(await callsOf("orca_switch_branch")).toEqual([]);
  });

  it("draws no worktree section when the project has none (A-25)", async () => {
    await openBranches();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    expect(await callsOf("orca_git_worktrees")).toEqual([{ repo: "proj_example-app", environment: null }]);
    expect(await textsOf(".orca-dest-pop .orca-dest-name")).toEqual(["ローカル", "リモート"]);
  });

  it("draws the branches at once and puts the worktree section in when its read is answered (A-25)", async () => {
    await openBranches({ orca_git_worktrees: holds });
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    expect(await textsOf(".orca-dest-pop .orca-dest-name")).toEqual(["ローカル", "リモート"]);
    await waitForCalls("orca_git_worktrees");
    await release("orca_git_worktrees", gitWorktrees());
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    expect(await textsOf(".orca-dest-pop .orca-dest-name")).toEqual(["worktree", "ローカル", "リモート"]);
  });

  it("asks for the worktrees only when the local branches have answered (A-25)", async () => {
    await openBranches({ orca_local_branches: holds, orca_git_worktrees: gitWorktrees() });
    await waitForCalls("orca_local_branches");
    await browser.pause(400);
    expect(await callsOf("orca_git_worktrees")).toEqual([]);
    await release("orca_local_branches", [local("feat/a", { current: true }), local("main", { inUse: true }), local("feat/c")]);
    await waitForCalls("orca_git_worktrees");
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
  });

  it("uses the worktrees read for the next list that opens while they are fresh, and asks again when they are not (A-25)", async () => {
    await openFiles({ ...branchFixtures({ orca_git_worktrees: gitWorktrees() }), ...timers({ orcaClock: 1000 }) });
    await waitForCount("#orca-files-tree .orca-file", 4);
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    await browser.keys("Escape");
    await expect($(".orca-dest-pop")).not.toExist();
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    expect(await callsOf("orca_git_worktrees")).toEqual([{ repo: "proj_example-app", environment: null }]);
    await browser.keys("Escape");
    await expect($(".orca-dest-pop")).not.toExist();
    // The page's clock goes 3 seconds on (it keeps whole seconds, so at least 2), past the 1 second that the read is kept.
    const later = new Date(Date.now() + 3000);
    await setClock(`${isoDate(later)}T${later.toTimeString().slice(0, 8)}`);
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    expect(await waitForCalls("orca_git_worktrees", 2)).toHaveLength(2);
  });

  it("asks for the worktrees again after a switch of the branch (A-25)", async () => {
    await openBranches({ orca_git_worktrees: gitWorktrees() });
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    await mock("orca_overview", onFeatC());
    await branchPick("local", "feat/c").click();
    await waitForCalls("orca_switch_branch");
    await expect(branchButton()).toHaveText("feat/c");
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    expect(await waitForCalls("orca_git_worktrees", 2)).toHaveLength(2);
  });

  it("says why on a card when the worktree read failed, and keeps the branches (A-25)", async () => {
    await openBranches({ orca_git_worktrees: rejects("worktree の一覧を読めません") });
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    expect(await textsOf(".orca-dest-pop .orca-dest-name")).toEqual(["worktree", "ローカル", "リモート"]);
    await waitForCard("worktree の一覧を読めません");
  });

  it("shows the worktree picked in the file pane: its files are read with its path, and the heading is its own (A-25)", async () => {
    await openBranches({ orca_git_worktrees: gitWorktrees() });
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    const files = await mock("orca_files_list", root());
    await worktreePick("work").click();
    await expect($(".orca-dest-pop")).not.toExist();
    expect(await waitForCalls(files)).toEqual([{ path: GIT_ONLY, dir: "", ignored: false, environment: null }]);
    await expect($("#orca-files-title")).toHaveText("example-app ・ work ・ feat/w");
    await expect(branchButton()).toHaveText("feat/w");
    // The tabs of the work pane stay, and nothing was switched.
    expect(await callsOf("orca_switch_branch")).toEqual([]);
    expect(await tabTitles()).toEqual(["Write the docs"]);
    // The list of the worktree that is shown has the check on it, and the branches are the ones of that worktree.
    // The first list read the branches of the worktree of the tab, and `mock` forgets that call: the calls counted are the ones of the list opened now.
    expect(await callsOf("orca_local_branches")).toEqual([{ path: "/work/example-app", environment: null }]);
    await mock("orca_local_branches", [local("feat/w", { current: true }), local("main")]);
    await branchButton().click();
    await waitForCount('.orca-dest-pop .orca-branch-row[data-kind="local"]', 2);
    expect(await callsOf("orca_local_branches")).toEqual([{ path: GIT_ONLY, environment: null }]);
    expect(await worktreeRows()).toEqual([
      ["example-app", "feat/a", null, "false", false],
      ["work", "feat/w", "git", "true", true],
    ]);
  });

  it("keeps the picked worktree for the files opened in it, and goes back to the worktree of the tab when another tab is selected (A-25)", async () => {
    await openBranches({ orca_git_worktrees: gitWorktrees() });
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    await worktreePick("work").click();
    await expect($("#orca-files-title")).toHaveText("example-app ・ work ・ feat/w");
    await openA();
    // The file is read in the picked worktree, and its tab keeps the pane on it.
    expect(await callsOf("orca_file_read")).toEqual([{ path: GIT_ONLY, relative: "a.rs", environment: null }]);
    await expect($("#orca-files-title")).toHaveText("example-app ・ work ・ feat/w");
    await tabOf(claude).$(".orca-tab-btn").click();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
  });

  it("only closes the list when the worktree the pane shows is pressed (A-25)", async () => {
    await openBranches({ orca_git_worktrees: gitWorktrees() });
    await waitForCount(".orca-dest-pop .orca-branch-row", 7);
    const files = await mock("orca_files_list", root());
    await worktreePick("example-app").click();
    await expect($(".orca-dest-pop")).not.toExist();
    await settle();
    expect(await callsOf(files)).toEqual([]);
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
  });

  it("switches to a remote branch with its name as Orca lists it (A-25)", async () => {
    await openBranches();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    await mock("orca_overview", onFeatC());
    await branchPick("remote", "origin/feat/d").click();
    expect(await waitForCalls("orca_switch_branch")).toEqual([{ path: "/work/example-app", kind: "remote", name: "origin/feat/d", environment: null }]);
    await expect($(".orca-dest-pop")).not.toExist();
  });

  it("remembers the remote branch picked, with the project and the Orca, and a local branch not (A-25)", async () => {
    await openBranches();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    await mock("orca_overview", onFeatC());
    await branchPick("remote", "origin/feat/d").click();
    expect(await waitForCalls("orca_branch_used")).toEqual([{ repo: "proj_example-app", name: "origin/feat/d", environment: null }]);
    await waitForCalls("orca_switch_branch");
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    const used = await mock("orca_branch_used", null);
    await branchPick("local", "feat/a").click();
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    await branchPick("local", "feat/c").click();
    await waitForCalls("orca_switch_branch", 2);
    await settle();
    expect(await callsOf(used)).toEqual([]);
  });

  it("switches and shows no error when remembering the remote branch picked fails (A-25)", async () => {
    await openBranches({ orca_branch_used: rejects("orca-branch-recent.json を書けません") });
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    await mock("orca_overview", onFeatC());
    await branchPick("remote", "origin/feat/d").click();
    expect(await waitForCalls("orca_branch_used")).toHaveLength(1);
    expect(await waitForCalls("orca_switch_branch")).toEqual([{ path: "/work/example-app", kind: "remote", name: "origin/feat/d", environment: null }]);
    await expect($(".orca-dest-pop")).not.toExist();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/c");
    await settle();
    await expect($(CARDS)).not.toExist();
    // The notice element is always in the page and only hidden when nothing is said.
    await expect($(".toast")).not.toBeDisplayed();
  });

  it("only closes the list on the branch the worktree is on, and calls nothing on a branch in use (A-25)", async () => {
    await openBranches();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    await browser.execute((once) => {
      if (window.__e2e_once__(once)) document.querySelector<HTMLElement>('.orca-dest-pop .orca-branch-row[data-name="main"]')!.click();
    }, onceId());
    await expect($(".orca-dest-pop")).toBeDisplayed();
    await branchPick("local", "feat/a").click();
    await expect($(".orca-dest-pop")).not.toExist();
    await settle();
    expect(await callsOf("orca_switch_branch")).toEqual([]);
    await expect($(CARDS)).not.toExist();
  });

  it("says a switch that worked with a warning in a notice and reads again (A-25)", async () => {
    await openBranches({ orca_switch_branch: { branch: "feat/c", warning: "post-checkout hook failed" } });
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    const overview = await mock("orca_overview", onFeatC());
    await branchPick("local", "feat/c").click();
    await expect($(".toast")).toHaveText(expect.stringContaining("feat/c に切り替えました: post-checkout hook failed"));
    await waitForCalls(overview);
    await expect($(CARDS)).not.toExist();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/c");
  });

  it("shows Orca's refusal on a card, and reads nothing again (A-25)", async () => {
    await openBranches({ orca_switch_branch: rejects("未コミットの変更があるため切り替えられません") });
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    const overview = await mock("orca_overview", onFeatC());
    const files = await mock("orca_files_list", root());
    await branchPick("local", "feat/c").click();
    await expect($(CARD)).toHaveText("未コミットの変更があるため切り替えられません");
    await expect($(".orca-dest-pop")).not.toExist();
    await settle();
    expect(await callsOf(overview)).toEqual([]);
    expect(await callsOf(files)).toEqual([]);
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
  });

  it("shows the message of the branches that cannot be read on a card, and the other section stays (A-25)", async () => {
    await openBranches({ orca_local_branches: rejects("worktree が見つかりません") });
    await waitForCard("worktree が見つかりません");
    await waitForCount(".orca-dest-pop .orca-branch-row", 2);
    expect(await branchRows()).toEqual(["origin/feat/a", "origin/feat/d"]);
  });

  // A-27: the history of the file pane. Rust reads the commits and the files of one (`orca_git_history`, `orca_commit_files`) and the diff of a file in a commit (`orca_commit_file_diff`); the page draws them, reads on at the end of the list and opens the diff tab.
  const commitId = (n: number) => `${n.toString(16).padStart(7, "0")}${"b".repeat(33)}`;
  const commitOf = (n: number, subject = `Commit ${n}`): OrcaCommit => ({ id: commitId(n), shortId: commitId(n).slice(0, 7), subject, author: "Alice Example", timeMs: Date.UTC(2024, 9, 17, 12, 0), parents: n > 1 ? [commitId(n - 1)] : [] });
  const page = (from: number, to: number, hasMore: boolean): OrcaCommitList => ({ commits: Array.from({ length: from - to + 1 }, (_, i) => commitOf(from - i)), hasMore, historyToken: "tok-1", historyChanged: false });
  const fileOf = (path: string, extra: Partial<OrcaCommitFile> = {}): OrcaCommitFile => ({ status: "modified", path, oldPath: null, added: 3, removed: 1, ...extra });
  const changedFiles = (files: OrcaCommitFile[], extra: Partial<OrcaCommitFiles> = {}): OrcaCommitFiles => ({ files, total: files.length, parentId: commitId(2), ...extra });
  const paneMode = (label: string) => $(`#orca-files-bar [aria-label="${label}"]`);
  const commitRows = () => count("#orca-history-list .orca-commit");
  const commitRow = (n: number) => $(`#orca-history-list .orca-commit[data-id="${commitId(n)}"]`);
  const historyFile = (path: string) => $(`#orca-history-files .orca-hfile[data-path="${path}"]`);
  const historyFixtures = (extra: Record<string, unknown> = {}) => ({ orca_git_history: page(3, 1, false), orca_commit_files: changedFiles([fileOf("src/a.rs"), fileOf("b.md", { status: "added", added: 10, removed: 0 })]), orca_commit_file_diff: diffOfA(), ...extra });
  async function openHistory(fixtures: Record<string, unknown> = {}) {
    await openFiles(historyFixtures(fixtures));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await paneMode("履歴").click();
    await expect($("#orca-history")).toBeDisplayed();
  }
  const pressTwice = (selector: string) =>
    browser.execute(
      (q, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(q)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      },
      selector,
      onceId(),
    );

  it("has the buttons of the history, of the language server, of the database, of Jira, of Todo and of the files in the top row, and shows the files at the start without reading the history (A-27, A-34)", async () => {
    await openFiles(historyFixtures());
    await waitForCount("#orca-files-tree .orca-file", 4);
    const bar = await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-files-bar > button")].map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-pressed"), b.querySelector("svg") !== null]));
    expect(bar).toEqual([["履歴", "false", true], ["言語サーバー", "false", true], ["データベース", "false", true], ["Jira", "false", true], ["Todo", "false", true], ["ファイル", "true", true]]);
    await expect($("#orca-files-tree")).toBeDisplayed();
    await expect($("#orca-history")).not.toBeDisplayed();
    await expect($("#orca-database")).not.toBeDisplayed();
    expect(await callsOf("orca_git_history")).toEqual([]);
  });

  // A-43: the database part of the file pane. It draws the tree of the database screen (D-3) with the same commands, and reads nothing until it is shown.
  const direct = databaseProfile("p1", "Example direct");
  const tunnel = databaseProfile("p2", "Example tunnel", { script: "exec forward-port", dbHost: "db.internal.example.com" });
  const dbFixtures = (extra: Record<string, unknown> = {}) => ({ database_profiles: [direct, tunnel], database_connections: [], ...extra });
  const dbRow = (key: string) => $(`#orca-database [data-key="${key}"]`);
  const dbDot = (id: string) => $(`#orca-database [data-key="${id}"] .database-dot`);
  const dbNames = () => textsOf("#orca-database .database-btn");
  async function openDatabasePart(extra: Record<string, unknown> = {}) {
    await openFiles(dbFixtures(extra));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await paneMode("データベース").click();
    await waitForCount("#orca-database .database-item", 2);
  }
  // The page's own right button on the row of `key` of the database part.
  const dbRightPress = (key: string) =>
    browser.execute(
      (k, once) => {
        if (!window.__e2e_once__(once)) return;
        const row = document.querySelector(`#orca-database [data-key="${k}"]`)!;
        const r = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + 40, clientY: r.top + r.height / 2 }));
      },
      key,
      onceId(),
    );

  it("shows the connections of the database screen in the fourth part, reads them when the part is shown, and hides the heading (A-43)", async () => {
    await openFiles(dbFixtures());
    await waitForCount("#orca-files-tree .orca-file", 4);
    expect(await callsOf("database_profiles")).toEqual([]);
    expect(await callsOf("database_connections")).toEqual([]);
    await paneMode("データベース").click();
    await waitForCount("#orca-database .database-item", 2);
    expect(await dbNames()).toEqual(["Example direct", "Example tunnel"]);
    await expect(paneMode("データベース")).toHaveAttribute("aria-pressed", "true");
    await expect(paneMode("ファイル")).toHaveAttribute("aria-pressed", "false");
    await expect($("#orca-database")).toBeDisplayed();
    await expect($("#orca-files-tree")).not.toBeDisplayed();
    await expect($("#orca-history")).not.toBeDisplayed();
    await expect($("#orca-files-head")).not.toBeDisplayed();
    expect(await callsOf("database_profiles")).toEqual([null]);
    expect(await callsOf("database_connections")).toEqual([null]);
    expect(await textsOf("#orca-database")).toEqual(["Example directExample tunnel"]);
    expect(await count("#orca-database [placeholder]")).toBe(0);
    await paneMode("ファイル").click();
    await expect($("#orca-database")).not.toBeDisplayed();
    await expect($("#orca-files-head")).toBeDisplayed();
    await expect($("#orca-files-tree")).toBeDisplayed();
    expect(await callsOf("database_profiles")).toHaveLength(1);
    await paneMode("データベース").click();
    await waitForCalls("database_profiles", 2);
    await expect($("#orca-database")).toBeDisplayed();
  });

  it("marks a connection that Rust holds open with a green dot and a closed row, and opens it with the press (A-43)", async () => {
    await openDatabasePart({ database_connections: ["p2"], database_connect: ["shop"] });
    await expect(dbDot("p2")).toHaveAttribute("data-state", "connected");
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    await expect(dbRow("p2")).toHaveAttribute("aria-expanded", "false");
    expect(await count("#orca-database .database-children")).toBe(0);
    await dbRow("p2").click();
    expect(await waitForCalls("database_connect")).toEqual([{ id: "p2" }]);
    await waitForCount("#orca-database .database-children .database-btn", 1);
  });

  it("opens a connection and a database with the commands of D-3, and closes the rows with the next press (A-43)", async () => {
    await openDatabasePart({ database_connect: ["information_schema", "shop"], database_tables: [databaseTable("orders"), databaseTable("users")] });
    await dbRow("p1").click();
    expect(await waitForCalls("database_connect")).toEqual([{ id: "p1" }]);
    await waitForCount("#orca-database .database-children .database-btn", 2);
    expect(await dbNames()).toEqual(["Example direct", "information_schema", "shop", "Example tunnel"]);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connected");
    await expect(dbRow("p1")).toHaveAttribute("aria-expanded", "true");
    await expect(dbRow("p1")).toHaveAttribute("aria-pressed", "true");
    await dbRow("p1/d/shop").click();
    expect(await waitForCalls("database_tables")).toEqual([{ id: "p1", database: "shop" }]);
    await waitForCount("#orca-database [data-key^='p1/d/shop/t/']", 2);
    expect(await dbNames()).toEqual(["Example direct", "information_schema", "shop", "orders", "users", "Example tunnel"]);
    await dbRow("p1/d/shop").click();
    await expect(dbRow("p1/d/shop")).toHaveAttribute("aria-expanded", "false");
    expect(await count("#orca-database [data-key^='p1/d/shop/t/']")).toBe(0);
    await dbRow("p1").click();
    await expect(dbRow("p1")).toHaveAttribute("aria-expanded", "false");
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connected");
    expect(await count("#orca-database .database-children")).toBe(0);
    await settle();
    expect(await callsOf("database_connect")).toHaveLength(1);
    expect(await callsOf("database_tables")).toHaveLength(1);
  });

  it("shows the error of a connection that cannot be opened on a card and opens it again at the next press (A-43)", async () => {
    await openDatabasePart({ database_connect: { __e2e_reject__: "接続できません" } });
    await dbRow("p1").click();
    await waitForCard("接続できません");
    expect(await count("#orca-database .database-note")).toBe(0);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    await mock("database_connect", ["shop"]);
    await dbRow("p1").click();
    await waitForCount("#orca-database .database-children .database-btn", 1);
    await waitForCount(CARDS, 0);
  });

  it("closes the card of the error of a connection and of a read of tables with its ×, calls nothing, and reads again at the next press (A-43)", async () => {
    await openDatabasePart({ database_connect: { __e2e_reject__: "接続できません" }, database_disconnect: null });
    await dbRow("p1").click();
    await waitForCard("接続できません");
    await $(`${CARDS} .error-card-close`).click();
    await waitForCount(CARDS, 0);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    expect(await callsOf("database_connect")).toHaveLength(1);
    await mock("database_connect", ["shop"]);
    await mock("database_tables", { __e2e_reject__: "MySQL がエラーを返しました (1142): SELECT command denied" });
    // Rust still holds the session, so the failed read is not a lost connection (D-3).
    await mock("database_connections", ["p1"]);
    await dbRow("p1").click();
    await waitForCount("#orca-database .database-children .database-btn", 1);
    await dbRow("p1/d/shop").click();
    await waitForCard("SELECT command denied");
    await $(`${CARDS} .error-card-close`).click();
    await waitForCount(CARDS, 0);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connected");
    expect(await callsOf("database_tables")).toHaveLength(1);
    expect(await callsOf("database_disconnect")).toHaveLength(0);
    await mock("database_tables", [databaseTable("orders")]);
    await dbRow("p1/d/shop").click();
    await waitForCount("#orca-database [data-key^='p1/d/shop/t/']", 1);
  });

  it("draws the last line of the script while a connection opens, and drops the line of a connection that is not opening (A-43)", async () => {
    await openDatabasePart({ database_connect: holds });
    await dbRow("p1").click();
    await waitForCalls("database_connect");
    await expect($("#orca-database .database-note")).toHaveText("接続中…");
    await emitEvent("database-script-output", { id: "p2", line: "of another connection" });
    await emitEvent("database-script-output", { id: "p1", line: "<b>forwarding</b> port 3307" });
    await expect($("#orca-database .database-note")).toHaveText("<b>forwarding</b> port 3307");
    expect(await count("#orca-database .database-note b")).toBe(0);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connecting");
    await release("database_connect", ["shop"]);
    await waitForCount("#orca-database .database-children .database-btn", 1);
    expect(await count("#orca-database .database-note")).toBe(0);
    await emitEvent("database-script-output", { id: "p1", line: "late" });
    await settle();
    expect(await count("#orca-database .database-note")).toBe(0);
  });

  it("draws the last line of the script when a connection that this part holds open is opened again, in place of 読み込み中… (A-43)", async () => {
    await openDatabasePart({ database_connect: ["shop"] });
    await dbRow("p1").click();
    await waitForCount("#orca-database .database-children .database-btn", 1);
    await dbRow("p1").click();
    await waitForCount("#orca-database .database-children", 0);
    await mock("database_connect", holds);
    await dbRow("p1").click();
    await waitForCalls("database_connect");
    await expect($("#orca-database .database-note")).toHaveText("読み込み中…");
    await emitEvent("database-script-output", { id: "p1", line: "forwarding port 3307" });
    await expect($("#orca-database .database-note")).toHaveText("forwarding port 3307");
    // The line is put into the note in place: the tree is not made again for each line.
    await browser.execute(() => {
      (document.querySelector("#orca-database .database-note") as HTMLElement & { kept?: boolean }).kept = true;
    });
    await emitEvent("database-script-output", { id: "p1", line: "second" });
    await expect($("#orca-database .database-note")).toHaveText("second");
    expect(await browser.execute(() => (document.querySelector("#orca-database .database-note") as HTMLElement & { kept?: boolean }).kept === true)).toBe(true);
    await release("database_connect", ["shop"]);
    await waitForCount("#orca-database .database-children .database-btn", 1);
    expect(await count("#orca-database .database-note")).toBe(0);
  });

  it("has a menu on a connection with the disconnect only while it is open, and on a database with the new query and the close (A-43)", async () => {
    await openDatabasePart({ database_connect: ["shop"], database_tables: [databaseTable("orders")], database_disconnect: null });
    await dbRightPress("p1");
    await settle();
    expect(await count(".menu")).toBe(0);
    await dbRow("p1").click();
    await waitForCount("#orca-database .database-children .database-btn", 1);
    await dbRow("p1/d/shop").click();
    await waitForCount("#orca-database [data-key='p1/d/shop/t/orders']", 1);
    // A table has the one row of the favorites, because the part follows a project (A-52).
    await dbRightPress("p1/d/shop/t/orders");
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["お気に入りに追加"]);
    await dbRightPress("p1/d/shop");
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["新規クエリ", "データベースを閉じる"]);
    await $('.menu button[role="menuitem"]:last-child').click();
    expect(await count("#orca-database [data-key^='p1/d/shop/t/']")).toBe(0);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connected");
    expect(await callsOf("database_disconnect")).toEqual([]);
    await dbRightPress("p1");
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["切断"]);
    await $('.menu button[role="menuitem"]').click();
    expect(await waitForCalls("database_disconnect")).toEqual([{ id: "p1" }]);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    expect(await count("#orca-database .database-children")).toBe(0);
    await expect(dbRow("p1")).toHaveAttribute("aria-pressed", "true");
  });

  it("has the disconnect in the menu of a connection that is opening, and disconnects it, and draws nothing of the answer that comes after (A-43)", async () => {
    await openDatabasePart({ database_connect: holds, database_disconnect: null });
    await dbRow("p1").click();
    await waitForCalls("database_connect");
    await emitEvent("database-script-output", { id: "p1", line: "forwarding port 3307" });
    await expect($("#orca-database .database-note")).toHaveText("forwarding port 3307");
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connecting");
    await dbRightPress("p1");
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["切断"]);
    await $('.menu button[role="menuitem"]').click();
    expect(await waitForCalls("database_disconnect")).toEqual([{ id: "p1" }]);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    expect(await count("#orca-database .database-note")).toBe(0);
    // The answer of an opening that was already done.
    await release("database_connect", ["shop"]);
    await settle();
    expect(await count("#orca-database .database-children")).toBe(0);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    // The answer of an opening that Rust stopped.
    await dbRow("p1").click();
    await waitForCalls("database_connect", 2);
    await dbRightPress("p1");
    await $('.menu button[role="menuitem"]').click();
    await waitForCalls("database_disconnect", 2);
    await release("database_connect", rejects("接続を切断しました"));
    await settle();
    expect(await count("#orca-database .database-note")).toBe(0);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    // The next press opens it, and only its own answer is drawn.
    await mock("database_connect", ["shop"]);
    await dbRow("p1").click();
    await waitForCount("#orca-database .database-children .database-btn", 1);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connected");
  });

  // A-43: a table, and the SQL of a database, as tabs of the work pane. The tab draws the body of the database screen (D-4 to D-6) and calls its commands.
  const shopRecords = databaseRecords(["id", "name"], [[databaseCell("1", "number"), databaseCell("Alice")]], { summary: "1–1 行目", tsv: "id\tname\n1\tAlice" });
  const dbTabs = () => textsOf('.orca-tab[data-database="true"] .orca-tab-title');
  const dbTabId = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>('.orca-tab[data-database="true"]')].map((t) => t.dataset.tab));
  const dbCells = () => browser.execute(() => [...document.querySelectorAll(".orca-database-tab .database-grid tbody tr")].map((tr) => [...tr.querySelectorAll("td.database-cell")].map((td) => td.textContent)));
  // The tree of the part open on the connection p1, its database shop and its two tables.
  async function openShop(extra: Record<string, unknown> = {}) {
    await openDatabasePart({ database_connect: ["shop"], database_tables: [databaseTable("orders"), databaseTable("users")], database_records: shopRecords, ...extra });
    await dbRow("p1").click();
    await waitForCount("#orca-database .database-children .database-btn", 1);
    await dbRow("p1/d/shop").click();
    await waitForCount("#orca-database [data-key^='p1/d/shop/t/']", 2);
  }
  const waitForDbSql = () => waitForCount(".orca-database-tab [data-key='sql-input'] .cm-content", 1);
  const dbSqlText = () =>
    browser.execute(() => {
      const dom = document.querySelector(".orca-database-tab [data-key='sql-input'] .cm-editor");
      return window.__e2e_editors__.find((editor) => editor.dom === dom)?.text() ?? "";
    });
  const typeSql = async (add: string) => {
    await waitForDbSql();
    await browser.execute(
      (t, once) => {
        if (!window.__e2e_once__(once)) return;
        const dom = document.querySelector(".orca-database-tab [data-key='sql-input'] .cm-editor");
        window.__e2e_editors__.find((editor) => editor.dom === dom)?.edit(t);
      },
      add,
      onceId(),
    );
  };

  // A-52: the favorite tables of the selected project, above the tree of the database part.
  const orders = { connection: "p1", database: "shop", table: "orders" };
  const audit = { connection: "p2", database: "ops", table: "audit" };
  const gone = { connection: "gone", database: "x", table: "y" };
  const favNames = () => textsOf("#orca-database .database-fav .database-name");
  const favKey = (c: { connection: string; database: string; table: string }) => `fav/${c.connection}/d/${c.database}/t/${c.table}`;
  const setCall = (c: { connection: string; database: string; table: string }, on: boolean) => ({ environment: null, project: "proj_example-app", ...c, on });
  const itemTexts = () => textsOf('.menu button[role="menuitem"]');

  it("draws the favorite tables of the selected project above the tree, with the database and the connection, and not those of a connection that is gone (A-52)", async () => {
    await openDatabasePart({ database_favorites: [orders, gone, audit] });
    expect(await waitForCalls("database_favorites")).toEqual([{ environment: null, project: "proj_example-app" }]);
    await waitForCount("#orca-database .database-fav", 2);
    expect(await favNames()).toEqual(["orders", "audit"]);
    expect(await textsOf("#orca-database .database-fav .database-sub")).toEqual(["shop · Example direct", "ops · Example tunnel"]);
    expect(await browser.execute(() => document.querySelector("#orca-database")!.firstElementChild!.className)).toBe("database-favorites");
    expect(await count("#orca-database .database-item")).toBe(2);
    expect(await count("#orca-database [placeholder]")).toBe(0);
    expect(await callsOf("database_connect")).toEqual([]);
    expect(await callsOf("database_records")).toEqual([]);
  });

  it("draws no section for a project with no favorite, and none while no project is selected, and reads when a project is selected (A-52)", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), dbFixtures({ database_favorites: [orders], orca_files_list: root() }));
    await filesToggle().click();
    await paneMode("データベース").click();
    await waitForCount("#orca-database .database-item", 2);
    expect(await count("#orca-database .database-favorites")).toBe(0);
    expect(await callsOf("database_favorites")).toEqual([]);
    await selectProject("example-app");
    expect(await waitForCalls("database_favorites")).toEqual([{ environment: null, project: "proj_example-app" }]);
    await waitForCount("#orca-database .database-fav", 1);
    await mock("database_favorites", []);
    await selectProject("example-api");
    await waitForCount("#orca-database .database-favorites", 0);
    expect(await callsOf("database_favorites")).toEqual([{ environment: null, project: "proj_example-api" }]);
  });

  it("reads the favorites again when another project is selected, with no other read, and draws each project's own (A-52)", async () => {
    await openDatabasePart({ database_favorites: [orders] });
    await waitForCount("#orca-database .database-fav", 1);
    expect(await favNames()).toEqual(["orders"]);
    expect(await callsOf("database_favorites")).toEqual([{ environment: null, project: "proj_example-app" }]);
    await mock("database_favorites", [audit]);
    await selectProject("example-api");
    expect(await waitForCalls("database_favorites")).toEqual([{ environment: null, project: "proj_example-api" }]);
    await browser.waitUntil(async () => (await favNames()).join() === "audit", { timeoutMsg: "the favorites of the other project were never drawn" });
    await mock("database_favorites", [orders]);
    await selectProject("example-app");
    expect(await waitForCalls("database_favorites")).toEqual([{ environment: null, project: "proj_example-app" }]);
    await browser.waitUntil(async () => (await favNames()).join() === "orders", { timeoutMsg: "the favorites of the first project were never drawn again" });
    expect(await callsOf("database_profiles")).toHaveLength(1);
  });

  it("opens the connection of a favorite that is not open, and then its table as a tab, and opens only the table when the connection is open (A-52)", async () => {
    await openDatabasePart({ database_favorites: [orders, audit], database_connect: ["shop"], database_records: shopRecords });
    await waitForCount("#orca-database .database-fav", 2);
    await dbRow(favKey(orders)).click();
    expect(await waitForCalls("database_connect")).toEqual([{ id: "p1" }]);
    expect(await waitForCalls("database_records")).toEqual([{ id: "p1", database: "shop", table: "orders", page: 0, estimate: null }]);
    await waitForCount(".orca-database-tab .database-grid", 1);
    expect(await dbTabs()).toEqual(["orders · Example direct"]);
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connected");
    expect(await callsOf("database_tables")).toEqual([]);
    await dbRow(favKey(orders)).click();
    await waitForCalls("database_records", 2);
    expect(await callsOf("database_connect")).toHaveLength(1);
    expect(await dbTabs()).toEqual(["orders · Example direct"]);
    await dbRow(favKey(audit)).click();
    await waitForCalls("database_connect", 2);
    expect((await callsOf("database_connect"))[1]).toEqual({ id: "p2" });
    await waitForCount(".orca-database-tab .database-grid", 1);
    expect(await dbTabs()).toEqual(["orders · Example direct", "audit · Example tunnel"]);
  });

  it("shows the failure to open the connection of a favorite as the card of the connection, and opens no tab (A-52)", async () => {
    await openDatabasePart({ database_favorites: [orders], database_connect: rejects("接続できません") });
    await waitForCount("#orca-database .database-fav", 1);
    await dbRow(favKey(orders)).click();
    await waitForCard("接続できません");
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    expect(await callsOf("database_records")).toEqual([]);
    expect(await count('.orca-tab[data-database="true"]')).toBe(0);
    expect(await favNames()).toEqual(["orders"]);
  });

  it("adds a table to the favorites from the menu of its row, marks it with a star, and takes it off from the menu of the tree row and of the favorite row (A-52)", async () => {
    await openShop({ database_favorites: [] });
    await waitForCalls("database_favorites");
    expect(await count("#orca-database .database-favorites")).toBe(0);
    await dbRightPress("p1/d/shop/t/orders");
    expect(await itemTexts()).toEqual(["お気に入りに追加"]);
    await mock("database_favorite_set", [orders]);
    await $('.menu button[role="menuitem"]').click();
    expect(await waitForCalls("database_favorite_set")).toEqual([setCall(orders, true)]);
    await waitForCount("#orca-database .database-fav", 1);
    expect(await favNames()).toEqual(["orders"]);
    expect(await count('#orca-database [data-key="p1/d/shop/t/orders"] .database-star')).toBe(1);
    expect(await count('#orca-database [data-key="p1/d/shop/t/users"] .database-star')).toBe(0);
    await dbRightPress("p1/d/shop/t/orders");
    expect(await itemTexts()).toEqual(["お気に入りから外す"]);
    await mock("database_favorite_set", []);
    await $('.menu button[role="menuitem"]').click();
    expect(await waitForCalls("database_favorite_set")).toEqual([setCall(orders, false)]);
    await waitForCount("#orca-database .database-favorites", 0);
    expect(await count("#orca-database .database-star")).toBe(0);
    await mock("database_favorite_set", [orders]);
    await dbRightPress("p1/d/shop/t/orders");
    await $('.menu button[role="menuitem"]').click();
    await waitForCount("#orca-database .database-fav", 1);
    await dbRightPress(favKey(orders));
    expect(await itemTexts()).toEqual(["お気に入りから外す"]);
    await mock("database_favorite_set", []);
    await $('.menu button[role="menuitem"]').click();
    expect(await waitForCalls("database_favorite_set")).toEqual([setCall(orders, false)]);
    await waitForCount("#orca-database .database-favorites", 0);
  });

  it("shows the refusal of a change of the favorites as a card and keeps the section as it was (A-52)", async () => {
    await openShop({ database_favorites: [audit], database_favorite_set: rejects("お気に入りは 100 件までです") });
    await waitForCount("#orca-database .database-fav", 1);
    await dbRightPress("p1/d/shop/t/orders");
    await $('.menu button[role="menuitem"]').click();
    await waitForCard("お気に入りは 100 件までです");
    expect(await favNames()).toEqual(["audit"]);
    expect(await count("#orca-database .database-star")).toBe(1);
  });

  it("opens a table of the database part as a tab named after the table and the connection, selected, with its records read (A-43)", async () => {
    await openShop();
    expect(await callsOf("database_records")).toEqual([]);
    await dbRow("p1/d/shop/t/orders").click();
    expect(await waitForCalls("database_records")).toEqual([{ id: "p1", database: "shop", table: "orders", page: 0, estimate: null }]);
    await waitForCount(".orca-database-tab .database-grid", 1);
    expect(await dbTabs()).toEqual(["orders · Example direct"]);
    await expect(selectedTab()).toHaveText("orders · Example direct");
    await expect($(".orca-database-tab .database-work-title")).toHaveText("shop.orders");
    expect(await textsOf(".orca-database-tab .database-tab")).toEqual(["レコード", "構造", "SQL"]);
    expect(await dbCells()).toEqual([["1", "Alice"]]);
    await expect($(".orca-database-tab .database-range")).toHaveText("1–1 行目");
    await expect(dbRow("p1/d/shop/t/orders")).toHaveAttribute("aria-pressed", "true");
    expect(await count("#orca-database [placeholder]")).toBe(0);
    // The records of this tab are read only: none of the buttons that write (D-10), and no field in a cell.
    expect(await count('.orca-database-tab [data-key="remove"], .orca-database-tab [data-key="apply"], .orca-database-tab [data-key="revert"]')).toBe(0);
    await $(".orca-database-tab .database-grid tbody tr:first-child td:nth-child(3)").doubleClick();
    expect(await count(".orca-database-tab .database-cell input")).toBe(0);
  });

  it("opens a table that is open already by selecting its tab and reading its first page again, and another table as another tab (A-43)", async () => {
    await openShop();
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCalls("database_records");
    await waitForCount(".orca-database-tab .database-grid", 1);
    await dbRow("p1/d/shop/t/users").click();
    await waitForCalls("database_records", 2);
    await waitForCount(".orca-database-tab .database-grid", 1);
    expect(await dbTabs()).toEqual(["orders · Example direct", "users · Example direct"]);
    await expect($(".orca-database-tab .database-work-title")).toHaveText("shop.users");
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCalls("database_records", 3);
    expect(await dbTabs()).toEqual(["orders · Example direct", "users · Example direct"]);
    await expect($(".orca-database-tab .database-work-title")).toHaveText("shop.orders");
    expect((await callsOf("database_records")).map((c) => (c as { table: string }).table)).toEqual(["orders", "users", "orders"]);
  });

  it("reads the structure at every press of 構造 and runs the SQL of the tab with the connection and database of the table, with no other call (A-43)", async () => {
    await openShop({ database_structure: databaseStructure([databaseColumn("id", "int")]), database_sql: databaseSqlResult(["n"], [[databaseCell("1", "number")]]) });
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCount(".orca-database-tab .database-grid", 1);
    await $('.orca-database-tab [data-tab="structure"]').click();
    expect(await waitForCalls("database_structure")).toEqual([{ id: "p1", database: "shop", table: "orders" }]);
    await waitForCount(".orca-database-tab .database-structure", 1);
    await $('.orca-database-tab [data-tab="records"]').click();
    await $('.orca-database-tab [data-tab="structure"]').click();
    await waitForCalls("database_structure", 2);
    await $('.orca-database-tab [data-tab="sql"]').click();
    await typeSql("select 1");
    await $('.orca-database-tab [data-key="run"]').click();
    expect(await waitForCalls("database_sql")).toEqual([{ id: "p1", database: "shop", sql: "select 1" }]);
    await waitForCount(".orca-database-tab .database-grid", 1);
    expect(await callsOf("database_records")).toHaveLength(1);
  });

  it("draws a tab for each statement of a run in the SQL tab, and the footer of the one that is pressed (A-43, D-6)", async () => {
    await openShop({ database_sql: databaseSqlRun([databaseSqlStatement(["n"], [[databaseCell("1", "number")]], "1 行 / 2 ms"), databaseSqlStatement([], [], "3 行を変更 / 4 ms", "", "3 行を変更")]) });
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCount(".orca-database-tab .database-grid", 1);
    await $('.orca-database-tab [data-tab="sql"]').click();
    await typeSql("select 1; update orders set a = 1");
    await $('.orca-database-tab [data-key="run"]').click();
    expect(await waitForCalls("database_sql")).toEqual([{ id: "p1", database: "shop", sql: "select 1; update orders set a = 1" }]);
    await expect($(".orca-database-tab .database-range")).toHaveText("3 行を変更 / 4 ms");
    expect(await textsOf(".orca-database-tab .database-result-tabs [role='tab']")).toEqual(["1: 1 行", "2: 3 行を変更"]);
    await $('.orca-database-tab [data-key="result-0"]').click();
    await expect($(".orca-database-tab .database-range")).toHaveText("1 行 / 2 ms");
    expect(await count(".orca-database-tab .database-grid")).toBe(1);
    expect(await callsOf("database_sql")).toHaveLength(1);
  });

  it("writes the result of a run of one statement to a CSV file from the footer of the SQL tab, with the text it was run with (A-43, D-6)", async () => {
    await openShop({ database_sql: databaseSqlResult(["n"], [[databaseCell("1", "number")]]), database_sql_csv: { name: "shop.csv", rows: "1" } });
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCount(".orca-database-tab .database-grid", 1);
    await $('.orca-database-tab [data-tab="sql"]').click();
    const csv = $('.orca-database-tab [data-key="csv"]');
    await expect(csv).not.toExist();
    await typeSql("select 1");
    await $('.orca-database-tab [data-key="run"]').click();
    await waitForCalls("database_sql");
    await expect(csv).toBeEnabled();
    await expect(csv).toHaveAttribute("aria-label", "CSV に書き出す");
    await typeSql("select 2");
    await csv.click();
    expect(await waitForCalls("database_sql_csv")).toEqual([{ id: "p1", database: "shop", sql: "select 1" }]);
    await expect($(".toast")).toHaveText(expect.stringContaining("shop.csv に 1 行を書き出しました"));
    expect(await callsOf("database_sql")).toHaveLength(1);
  });

  it("draws no Output in the SQL tab before a run, opens it on a run, closes it with its button, and opens none for a run that only failed (A-43, D-6)", async () => {
    await openShop({ database_sql: databaseSqlResult(["n"], [[databaseCell("1", "number")]]) });
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCount(".orca-database-tab .database-grid", 1);
    await $('.orca-database-tab [data-tab="sql"]').click();
    await waitForDbSql();
    expect(await count(".orca-database-tab .database-output")).toBe(0);
    const fills = () =>
      browser.execute(() => {
        const field = document.querySelector(".orca-database-tab .database-sql-text")!.getBoundingClientRect();
        const box = document.querySelector(".orca-database-tab .database-sql")!.getBoundingClientRect();
        return box.bottom - field.bottom < 24;
      });
    expect(await fills()).toBe(true);
    await typeSql("select 1");
    await $('.orca-database-tab [data-key="run"]').click();
    await waitForCalls("database_sql");
    await expect($(".orca-database-tab .database-range")).toHaveText("1 行 / 3 ms");
    expect(await fills()).toBe(false);
    const close = $('.orca-database-tab [data-key="close-output"]');
    await expect(close).toHaveAttribute("aria-label", "Output を閉じる");
    await close.click();
    expect(await count(".orca-database-tab .database-output")).toBe(0);
    expect(await fills()).toBe(true);
    expect(await callsOf("database_sql")).toHaveLength(1);
    await mock("database_sql", databaseSqlRun([], "列が見つかりません (1054): Unknown column 'x' in 'field list'"));
    await $('.orca-database-tab [data-key="run"]').click();
    await waitForCard("列が見つかりません (1054): Unknown column 'x' in 'field list'");
    expect(await count(".orca-database-tab .database-output")).toBe(0);
  });

  it("closes the tab with its close button, calls nothing, and drops a read that ends after the tab was closed (A-43)", async () => {
    await openShop({ database_records: holds });
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCalls("database_records");
    await expect($(".orca-database-tab")).toExist();
    await $('.orca-tab[data-database="true"] .orca-tab-close').click();
    await expect($('.orca-tab[data-database="true"]')).not.toExist();
    await expect($(".orca-database-tab")).not.toExist();
    expect(await tabTitles()).toEqual(["Write the docs"]);
    await release("database_records", shopRecords);
    await settle();
    await expect($(".orca-database-tab")).not.toExist();
    expect(await count(CARDS)).toBe(0);
    expect(await callsOf("database_disconnect")).toEqual([]);
    expect(await callsOf("database_connect")).toHaveLength(1);
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCalls("database_records", 2);
    expect(await dbTabs()).toEqual(["orders · Example direct"]);
  });

  it("closes the tabs of a connection that is disconnected, and keeps the connection's row (A-43)", async () => {
    await openShop({ database_disconnect: null });
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCount(".orca-database-tab .database-grid", 1);
    await dbRightPress("p1");
    await $('.menu button[role="menuitem"]').click();
    expect(await waitForCalls("database_disconnect")).toEqual([{ id: "p1" }]);
    await expect($('.orca-tab[data-database="true"]')).not.toExist();
    await expect($(".orca-database-tab")).not.toExist();
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
  });

  it("opens the SQL of a database from its menu as a tab of its own, with no call and the field focused, and runs it (A-43)", async () => {
    await openShop({ database_sql: databaseSqlResult(["n"], [[databaseCell("1", "number")]]) });
    await dbRightPress("p1/d/shop");
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["新規クエリ", "データベースを閉じる"]);
    await $('.menu button[role="menuitem"]:first-child').click();
    await waitForDbSql();
    expect(await dbTabs()).toEqual(["SQL · shop · Example direct"]);
    await expect($(".orca-database-tab .database-work-title")).toHaveText("shop");
    expect(await count(".orca-database-tab .database-tab")).toBe(0);
    await browser.waitUntil(() => browser.execute(() => document.activeElement === document.querySelector(".orca-database-tab [data-key='sql-input'] .cm-content")), { timeoutMsg: "the SQL editor was never focused" });
    expect(await callsOf("database_sql")).toEqual([]);
    expect(await callsOf("database_records")).toEqual([]);
    await typeSql("select 1");
    await $('.orca-database-tab [data-key="run"]').click();
    expect(await waitForCalls("database_sql")).toEqual([{ id: "p1", database: "shop", sql: "select 1" }]);
    await waitForCount(".orca-database-tab .database-grid", 1);
    // A second new query is a second tab, with its own empty field.
    await dbRightPress("p1/d/shop");
    await $('.menu button[role="menuitem"]:first-child').click();
    await browser.waitUntil(async () => (await dbTabs()).length === 2, { timeoutMsg: "the second tab never opened" });
    expect(await count(".orca-database-tab .database-grid")).toBe(0);
    await waitForDbSql();
    expect(await dbSqlText()).toBe("");
  });

  it("reads the tables of the database for the SQL tab and offers them with the database beside each (A-43, D-6, #1703)", async () => {
    await openShop({ database_schema: databaseSchema(databaseSchemaTable("users", [["id", "bigint"]])) });
    await dbRightPress("p1/d/shop");
    await $('.menu button[role="menuitem"]:first-child').click();
    await waitForDbSql();
    expect(await waitForCalls("database_schema")).toEqual([{ id: "p1", database: "shop" }]);
    await typeSql("SELECT * FROM us");
    const popup = ".orca-database-tab .cm-tooltip-autocomplete";
    await browser.waitUntil(
      async () => {
        await browser.execute((once) => {
          if (!window.__e2e_once__(once)) return;
          const dom = document.querySelector(".orca-database-tab [data-key='sql-input'] .cm-editor");
          window.__e2e_editors__.find((e) => e.dom === dom)!.goTo(0, "SELECT * FROM us".length);
          const content = document.querySelector<HTMLElement>(".orca-database-tab [data-key='sql-input'] .cm-content")!;
          content.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", keyCode: 32, ctrlKey: true, bubbles: true, cancelable: true }));
        }, onceId());
        await browser.pause(150);
        return (await count(`${popup} li`)) > 0 && (await textsOf(`${popup} .cm-completionLabel`)).includes("users");
      },
      { timeoutMsg: "users was never offered" },
    );
    expect(await textsOf(`${popup} .cm-completionDetail`)).toContain("shop");
  });

  it("closes the tree and the tabs of a connection that the read of the tables for the completion shows lost (A-43, D-6)", async () => {
    await openShop({ database_schema: rejects("MySQL との接続が切れました。もう一度開いてください: broken pipe"), database_connections: [] });
    await dbRightPress("p1/d/shop");
    await $('.menu button[role="menuitem"]:first-child').click();
    // The failed read closes the tab, so the editor is not waited for.
    await waitForCalls("database_schema");
    await expect(dbRow("p1/d/shop")).not.toBeExisting();
    await expect(dbDot("p1")).toHaveAttribute("data-state", "closed");
    expect(await dbTabs()).toEqual([]);
  });

  it("keeps the tree and the tab of a connection that Rust still holds when the read of the tables for the completion fails (A-43, D-6)", async () => {
    await openShop({ database_schema: rejects("MySQL がエラーを返しました (1142): SELECT command denied"), database_connections: ["p1"] });
    await dbRightPress("p1/d/shop");
    await $('.menu button[role="menuitem"]:first-child').click();
    await waitForDbSql();
    await waitForCalls("database_schema");
    await waitForCalls("database_connections");
    await expect(dbDot("p1")).toHaveAttribute("data-state", "connected");
    expect(await dbTabs()).toEqual(["SQL · shop · Example direct"]);
    expect(await count(CARDS)).toBe(0);
  });

  it("splits a database tab from the work pane like any tab (A-43, A-17)", async () => {
    await openShop();
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCount(".orca-database-tab .database-grid", 1);
    const [id] = (await dbTabId()) as string[];
    await rightClickTab(id);
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["右に分割", "下に分割", "別ウィンドウで開く"]);
    await pickItem("右に分割");
    const asked = (await callsOf("orca_panes")).map((c) => (c as { op: { kind?: string; tab?: string; edge?: string } | null }).op);
    expect(asked).toContainEqual({ kind: "move", tab: id, pane: "p1", edge: "right" });
  });


  // A-46: a database tab in a window of its own, with the conditions to read it again (the table, its tab, the page of its records and the text of its SQL).
  it("opens a table in a window with its connection, database, table, tab and page, and the tab leaves the panes (A-46)", async () => {
    await openShop();
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCount(".orca-database-tab .database-grid", 1);
    const [id] = (await dbTabId()) as string[];
    await rightClickTab(id);
    await pickItem("別ウィンドウで開く");
    expect(await waitForCalls("orca_popout_open")).toEqual([{ tab: popoutTab(id, "", "orders · Example direct", { label: "", content: { kind: "database", connection: "p1", name: "Example direct", database: "shop", table: "orders", tab: "records", page: 0, sql: "" } }) }]);
    await browser.waitUntil(async () => (await dbTabs()).length === 0, { timeoutMsg: "the tab never left the strip" });
    await expect($(".orca-database-tab")).not.toBeDisplayed();
  });

  it("opens the SQL of a database in a window with the text that was typed (A-46)", async () => {
    await openShop();
    await dbRightPress("p1/d/shop");
    await $('.menu button[role="menuitem"]:first-child').click();
    await waitForCount(".orca-database-tab [data-key='sql-input']", 1);
    await typeSql("select 1");
    const [id] = (await dbTabId()) as string[];
    await rightClickTab(id);
    await pickItem("別ウィンドウで開く");
    expect(await waitForCalls("orca_popout_open")).toEqual([{ tab: popoutTab(id, "", "SQL · shop · Example direct", { label: "", content: { kind: "database", connection: "p1", name: "Example direct", database: "shop", table: null, tab: "sql", page: 0, sql: "select 1" } }) }]);
  });

  it("closes the tabs of a connection that a window found lost, the window's too, as it does for a connection that its own tab found lost (A-46)", async () => {
    await openShop();
    await dbRow("p1/d/shop/t/orders").click();
    await waitForCount(".orca-database-tab .database-grid", 1);
    const [id] = (await dbTabId()) as string[];
    await rightClickTab(id);
    await pickItem("別ウィンドウで開く");
    await waitForCalls("orca_popout_open");
    const open = await mock("database_connections", []);
    await sendPopout({ kind: "lost", tab: id, connection: "p1", error: "接続が切れました" });
    await waitForCalls(open);
    expect(await waitForCalls("orca_popout_end")).toEqual([{ tab: id }]);
    await expect(dbRow("p1/d/shop")).not.toBeExisting();
  });

  it("reads the history and the files of a commit in the environment of the worktree's row, whatever target the screen holds (A-27)", async () => {
    const studioMac = onThisMachine(orcaOverview(sample(), worktrees(), studio), "example-app");
    await openFiles(historyFixtures(), studioMac);
    await waitForCount("#orca-files-tree .orca-file", 4);
    await paneMode("履歴").click();
    expect(await waitForCalls("orca_git_history")).toEqual([{ path: "/work/example-app", limit: 50, skip: 0, historyToken: null, environment: null }]);
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    expect(await waitForCalls("orca_commit_files")).toEqual([{ path: "/work/example-app", commitId: commitId(3), environment: null }]);
  });

  it("switches to the history, which is read with the worktree and the first 50 commits, and back to the files, which are not read again (A-27)", async () => {
    await openHistory();
    await expect(paneMode("履歴")).toHaveAttribute("aria-pressed", "true");
    await expect(paneMode("ファイル")).toHaveAttribute("aria-pressed", "false");
    await expect($("#orca-files-tree")).not.toBeDisplayed();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
    expect(await waitForCalls("orca_git_history")).toEqual([{ path: "/work/example-app", limit: 50, skip: 0, historyToken: null, environment: null }]);
    const files = await mock("orca_files_list", root());
    const history = await mock("orca_git_history", page(3, 1, false));
    await paneMode("ファイル").click();
    await expect($("#orca-files-tree")).toBeDisplayed();
    await expect($("#orca-history")).not.toBeDisplayed();
    await paneMode("履歴").click();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await settle();
    expect(await callsOf(files)).toEqual([]);
    expect(await callsOf(history)).toEqual([]);
  });

  it("lists the commits in the order given with the subject, the short id and the time (A-27)", async () => {
    await openHistory();
    await waitForCount("#orca-history-list .orca-commit", 3);
    expect(await textsOf("#orca-history-list .orca-commit-subject")).toEqual(["Commit 3", "Commit 2", "Commit 1"]);
    expect(await textsOf("#orca-history-list .orca-commit-id")).toEqual(["0000003", "0000002", "0000001"]);
    expect(await textsOf("#orca-history-list .orca-commit-time")).toEqual(["2024/10/17", "2024/10/17", "2024/10/17"]);
    await expect($("#orca-history-files .orca-hfile")).not.toExist();
    await expect($(CARDS)).not.toExist();
  });

  it("reads the next commits at the end of the list with the number read so far as skip and the token of the first answer, and stops when there are no more (A-27)", async () => {
    await openFiles(historyFixtures({ orca_git_history: holds }));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await paneMode("履歴").click();
    await waitForCalls("orca_git_history");
    await release("orca_git_history", page(120, 71, true));
    await waitForCount("#orca-history-list .orca-commit", 50);
    await settle();
    expect(await callsOf("orca_git_history")).toHaveLength(1);
    const toEnd = () =>
      browser.execute(() => {
        const l = document.getElementById("orca-history-list")!;
        l.scrollTop = l.scrollHeight;
      });
    await toEnd();
    expect(await waitForCalls("orca_git_history", 2)).toEqual([
      { path: "/work/example-app", limit: 50, skip: 0, historyToken: null, environment: null },
      { path: "/work/example-app", limit: 50, skip: 50, historyToken: "tok-1", environment: null },
    ]);
    await release("orca_git_history", page(70, 21, true));
    await waitForCount("#orca-history-list .orca-commit", 100);
    await toEnd();
    await waitForCalls("orca_git_history", 3);
    await release("orca_git_history", page(20, 18, false));
    await waitForCount("#orca-history-list .orca-commit", 103);
    expect((await callsOf("orca_git_history"))[2]).toEqual({ path: "/work/example-app", limit: 50, skip: 100, historyToken: "tok-1", environment: null });
    await toEnd();
    await settle();
    expect(await callsOf("orca_git_history")).toHaveLength(3);
  });

  it("adds the next commits under the rows there are, and a click draws no row of the list again (A-27)", async () => {
    await openHistory();
    await waitForCount("#orca-history-list .orca-commit", 3);
    const mark = () =>
      browser.execute(() => {
        for (const row of document.querySelectorAll("#orca-history-list .orca-commit")) (row as HTMLElement & { kept?: boolean }).kept = true;
      });
    const kept = () => browser.execute(() => [...document.querySelectorAll("#orca-history-list .orca-commit")].filter((row) => (row as HTMLElement & { kept?: boolean }).kept === true).length);
    await mark();
    await commitRow(3).click();
    await waitForCount("#orca-history-files .orca-hfile", 2);
    await historyFile("src/a.rs").click();
    await expect(historyFile("src/a.rs")).toHaveAttribute("aria-pressed", "true");
    await commitRow(2).click();
    await expect(commitRow(2)).toHaveAttribute("aria-pressed", "true");
    await expect(commitRow(3)).toHaveAttribute("aria-pressed", "false");
    expect(await kept()).toBe(3);
  });

  it("draws a commit that Orca gives twice once (A-27)", async () => {
    await openFiles(historyFixtures({ orca_git_history: holds }));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await paneMode("履歴").click();
    await waitForCalls("orca_git_history");
    await release("orca_git_history", page(60, 11, true));
    await waitForCount("#orca-history-list .orca-commit", 50);
    await browser.execute(() => {
      const l = document.getElementById("orca-history-list")!;
      l.scrollTop = l.scrollHeight;
    });
    await waitForCalls("orca_git_history", 2);
    await release("orca_git_history", page(12, 8, false));
    await waitForCount("#orca-history-list .orca-commit", 53);
    expect(await count(`#orca-history-list .orca-commit[data-id="${commitId(11)}"]`)).toBe(1);
  });

  it("reads the list again from the start when Orca no longer holds the history it began (A-27)", async () => {
    await openFiles(historyFixtures({ orca_git_history: holds }));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await paneMode("履歴").click();
    await waitForCalls("orca_git_history");
    await release("orca_git_history", page(60, 11, true));
    await waitForCount("#orca-history-list .orca-commit", 50);
    await browser.execute(() => {
      const l = document.getElementById("orca-history-list")!;
      l.scrollTop = l.scrollHeight;
    });
    await waitForCalls("orca_git_history", 2);
    await release("orca_git_history", { commits: [], hasMore: false, historyToken: "tok-1", historyChanged: true });
    await waitForCalls("orca_git_history", 3);
    expect((await callsOf("orca_git_history"))[2]).toEqual({ path: "/work/example-app", limit: 50, skip: 0, historyToken: null, environment: null });
    await release("orca_git_history", { ...page(5, 1, false), historyToken: "tok-2" });
    await waitForCount("#orca-history-list .orca-commit", 5);
  });

  it("reads the files of the commit pressed, with its full id, and draws their marks, names and counts (A-27)", async () => {
    const files = changedFiles([fileOf("src/a.rs"), fileOf("b.md", { status: "added", added: 10, removed: 0 }), fileOf("c.png", { status: "modified", added: null, removed: null }), fileOf("docs/new.md", { status: "renamed", oldPath: "old.md", added: 0, removed: 0 })], { total: 7 });
    await openHistory({ orca_commit_files: files });
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    expect(await waitForCalls("orca_commit_files")).toEqual([{ path: "/work/example-app", commitId: commitId(3), environment: null }]);
    await waitForCount("#orca-history-files .orca-hfile", 4);
    await expect(commitRow(3)).toHaveAttribute("aria-pressed", "true");
    await expect(commitRow(2)).toHaveAttribute("aria-pressed", "false");
    const rows = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#orca-history-files .orca-hfile")].map((r) => [r.dataset.status, r.querySelector(".orca-hfile-st")!.textContent, r.querySelector(".orca-hfile-name")!.textContent, r.querySelector(".orca-hfile-dir")!.textContent, r.querySelector(".orca-hfile-n")!.textContent, r.title]),
    );
    expect(rows).toEqual([
      ["modified", "M", "a.rs", "src", "+3−1", "src/a.rs"],
      ["added", "A", "b.md", "", "+10−0", "b.md"],
      ["modified", "M", "c.png", "", "", "c.png"],
      ["renamed", "R", "new.md", "docs", "+0−0", "old.md → docs/new.md"],
    ]);
    // More files than the list holds: the rest is counted.
    await expect($("#orca-history-files .orca-file-note")).toHaveText("ほか 3 件");
    await commitRow(2).click();
    await waitForCalls("orca_commit_files", 2);
    expect((await callsOf("orca_commit_files"))[1]).toEqual({ path: "/work/example-app", commitId: commitId(2), environment: null });
    await expect(commitRow(2)).toHaveAttribute("aria-pressed", "true");
  });

  it("drops the files that come for a commit that is not the chosen one any more (A-27)", async () => {
    await openHistory({ orca_commit_files: holds });
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCalls("orca_commit_files");
    await commitRow(2).click();
    await waitForCalls("orca_commit_files", 2);
    await release("orca_commit_files", changedFiles([fileOf("stale.rs")]));
    await settle();
    await expect($("#orca-history-files .orca-hfile")).not.toExist();
    await release("orca_commit_files", changedFiles([fileOf("fresh.rs")]));
    await waitForCount("#orca-history-files .orca-hfile", 1);
    expect(await textsOf("#orca-history-files .orca-hfile-name")).toEqual(["fresh.rs"]);
  });

  it("opens the diff of a file of the commit as a tab on a double press, with the parent, the commit and the path, and the short id in the heading and the tab (A-27)", async () => {
    await openHistory();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCount("#orca-history-files .orca-hfile", 2);
    // A single press only chooses the file.
    await historyFile("src/a.rs").click();
    await expect(historyFile("src/a.rs")).toHaveAttribute("aria-pressed", "true");
    expect(await callsOf("orca_commit_file_diff")).toEqual([]);
    await pressTwice('#orca-history-files .orca-hfile[data-path="src/a.rs"]');
    expect(await waitForCalls("orca_commit_file_diff")).toEqual([{ path: "/work/example-app", commitId: commitId(3), parentId: commitId(2), relative: "src/a.rs", oldRelative: null, environment: null }]);
    expect(await callsOf("orca_file_diff")).toEqual([]);
    await expect(tabOf("diff:1")).toBeDisplayed();
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs 0000003"]);
    await expect(tabOf("diff:1").$(".orca-tab-btn")).toHaveAttribute("aria-selected", "true");
    await expect($(".orca-diff .orca-edit-path")).toHaveText("src/a.rs");
    await expect($(".orca-diff .orca-diff-commit")).toHaveText("0000003");
    await expect($(".orca-diff-count")).toHaveText("変更 2 件");
    await waitForCount(".orca-diff-rows .odf-row", 7);
    await expect($(CARDS)).not.toExist();
  });

  it("selects the diff tab that is open for the same file of the same commit and reads it again, and opens another tab for another commit (A-27)", async () => {
    await openHistory();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCount("#orca-history-files .orca-hfile", 2);
    await pressTwice('#orca-history-files .orca-hfile[data-path="src/a.rs"]');
    await waitForCalls("orca_commit_file_diff");
    await pressTwice('#orca-history-files .orca-hfile[data-path="src/a.rs"]');
    await waitForCalls("orca_commit_file_diff", 2);
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs 0000003"]);
    const calls = await callsOf("orca_commit_file_diff");
    expect(calls[1]).toEqual(calls[0]);
    await commitRow(2).click();
    await waitForCalls("orca_commit_files", 2);
    await waitForCount("#orca-history-files .orca-hfile", 2);
    await pressTwice('#orca-history-files .orca-hfile[data-path="src/a.rs"]');
    await waitForCalls("orca_commit_file_diff", 3);
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs 0000003", "a.rs 0000002"]);
  });

  it("sends no parent for the first commit and the old path for a renamed file, and Enter opens the diff too (A-27)", async () => {
    const first = changedFiles([fileOf("docs/new.md", { status: "renamed", oldPath: "old.md" })], { parentId: null });
    await openHistory({ orca_commit_files: first });
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(1).click();
    await waitForCount("#orca-history-files .orca-hfile", 1);
    await browser.execute((once) => {
      if (!window.__e2e_once__(once)) return;
      document.querySelector<HTMLElement>('#orca-history-files .orca-hfile[data-path="docs/new.md"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    }, onceId());
    expect(await waitForCalls("orca_commit_file_diff")).toEqual([{ path: "/work/example-app", commitId: commitId(1), parentId: null, relative: "docs/new.md", oldRelative: "old.md", environment: null }]);
  });

  it("repeats the call of the commit when the diff tab is read again (A-27)", async () => {
    await openHistory();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCount("#orca-history-files .orca-hfile", 2);
    await pressTwice('#orca-history-files .orca-hfile[data-path="b.md"]');
    await waitForCount(".orca-diff-rows .odf-row", 7);
    await diffButton("読み直す").click();
    await waitForCalls("orca_commit_file_diff", 2);
    const calls = await callsOf("orca_commit_file_diff");
    expect(calls[1]).toEqual({ path: "/work/example-app", commitId: commitId(3), parentId: commitId(2), relative: "b.md", oldRelative: null, environment: null });
    expect(await callsOf("orca_file_diff")).toEqual([]);
  });

  it("shows the reason on a card when the diff of the commit cannot be read (A-27)", async () => {
    await openHistory({ orca_commit_file_diff: rejects("バイナリのファイルの差分は表示できません") });
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCount("#orca-history-files .orca-hfile", 2);
    await pressTwice('#orca-history-files .orca-hfile[data-path="b.md"]');
    await waitForCard("バイナリのファイルの差分は表示できません");
    expect(await count(".orca-diff .orca-diff-rows > *")).toBe(0);
  });

  it("shows the reason of a list that cannot be read on a card, and the next return of the focus reads it again from the start (A-27)", async () => {
    await openHistory({ orca_git_history: rejects("Git の履歴を読めません") });
    await waitForCard("Git の履歴を読めません");
    expect(await count("#orca-history-list .orca-file-note")).toBe(0);
    await settle();
    expect(await callsOf("orca_git_history")).toHaveLength(1);
    await mock("orca_git_history", page(3, 1, false));
    await focusBack();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await expect($("#orca-history-list .orca-file-note")).not.toExist();
    expect(await callsOf("orca_git_history")).toEqual([{ path: "/work/example-app", limit: 50, skip: 0, historyToken: null, environment: null }]);
  });

  it("shows the reason of the files of a commit that cannot be read on a card, and says so for a commit with no file (A-27)", async () => {
    await openHistory({ orca_commit_files: rejects("コミットのファイルを読めません") });
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCard("コミットのファイルを読めません");
    expect(await count("#orca-history-files .orca-file-note")).toBe(0);
    await mock("orca_commit_files", changedFiles([]));
    await commitRow(2).click();
    await expect($("#orca-history-files .orca-file-note")).toHaveText("変更されたファイルはありません");
  });

  it("says so when the history has no commit (A-27)", async () => {
    await openHistory({ orca_git_history: { commits: [], hasMore: false, historyToken: null, historyChanged: false } });
    await expect($("#orca-history-list .orca-file-note")).toHaveText("コミットがありません");
  });

  it("reads the list again from the start when the focus comes back, and drops the chosen commit (A-27)", async () => {
    await openHistory();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCount("#orca-history-files .orca-hfile", 2);
    await mock("orca_git_history", page(4, 1, false));
    await focusBack();
    await waitForCount("#orca-history-list .orca-commit", 4);
    expect(await callsOf("orca_git_history")).toEqual([{ path: "/work/example-app", limit: 50, skip: 0, historyToken: null, environment: null }]);
    await expect($("#orca-history-files .orca-hfile")).not.toExist();
    await expect($('#orca-history-list .orca-commit[aria-pressed="true"]')).not.toExist();
  });

  it("follows the worktree of the selected tab: the list is read again, and the choice of the history stays (A-27)", async () => {
    const value = orcaOverview(sample(), [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" })], {
      terminals: [orcaTerminal("example-app", "zsh", { path: "/work/example-app-b", branch: "feat/b" })],
    });
    await openFiles(historyFixtures(), value);
    await paneMode("履歴").click();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCount("#orca-history-files .orca-hfile", 2);
    const history = await mock("orca_git_history", page(9, 7, false));
    await tabOf(zsh).$(".orca-tab-btn").click();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/b");
    expect(await waitForCalls(history)).toEqual([{ path: "/work/example-app-b", limit: 50, skip: 0, historyToken: null, environment: null }]);
    await browser.waitUntil(async () => (await textsOf("#orca-history-list .orca-commit-subject")).join() === "Commit 9,Commit 8,Commit 7", { timeoutMsg: "the list of the other worktree never showed" });
    await expect($("#orca-history-files .orca-hfile")).not.toExist();
    await expect($("#orca-history")).toBeDisplayed();
    await expect(paneMode("履歴")).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the branch button of the heading in the history, and reads the list again from the start after a switch (A-27, A-25)", async () => {
    await openFiles(historyFixtures(branchFixtures()));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await paneMode("履歴").click();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await expect(branchButton()).toHaveText("feat/a");
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    const history = await mock("orca_git_history", page(8, 6, false));
    await mock("orca_overview", onFeatC());
    await branchPick("local", "feat/c").click();
    expect(await waitForCalls(history)).toEqual([{ path: "/work/example-app", limit: 50, skip: 0, historyToken: null, environment: null }]);
    await browser.waitUntil(async () => (await textsOf("#orca-history-list .orca-commit-subject")).join() === "Commit 8,Commit 7,Commit 6", { timeoutMsg: "the new list never showed" });
    await expect(branchButton()).toHaveText("feat/c");
    await expect($("#orca-history")).toBeDisplayed();
  });

  it("keeps the choice and the list when the pane is hidden and shown again (A-27)", async () => {
    await openHistory();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await paneMode("履歴").click();
    await expect($("#orca-files")).not.toBeDisplayed();
    await $('.orca-pane-tools .orca-pane-tool[data-mode="history"]').click();
    await expect($("#orca-files")).toBeDisplayed();
    await expect($("#orca-history")).toBeDisplayed();
    await expect($("#orca-files-tree")).not.toBeDisplayed();
    await settle();
    expect(await commitRows()).toBe(3);
    expect(await callsOf("orca_git_history")).toHaveLength(1);
  });

  // #601: the clock of the Orca screen (10 seconds; 1 second here) reads again what the file pane and the panes show, with no return of the focus. #600: the heading follows the branch of the list a saved environment streams.
  const marked = (selector: string) => browser.execute((q) => document.querySelector<HTMLElement>(q)?.dataset.kept ?? null, selector);
  const markNode = (selector: string) =>
    browser.execute((q) => {
      document.querySelector<HTMLElement>(q)!.dataset.kept = "1";
    }, selector);

  it("reads the tree and the file shown again by the clock: a folder that did not change is not drawn again, a file with no unsaved typing takes the text of the disk and keeps its caret, one with unsaved typing is left alone, and a read that fails shows nothing (A-18)", async () => {
    await openFiles({ ...timers({ orcaClock: 250 }), editor_settings: { autosaveMs: 60000 } });
    await openA();
    // The same entries: the rows are the ones that were drawn.
    await markNode('.orca-file[data-path="a.rs"]');
    const same = await mock("orca_files_list", root());
    expect((await waitForCalls(same))[0]).toEqual({ path: "/work/example-app", dir: "", ignored: false, environment: null });
    await settle();
    expect(await marked('.orca-file[data-path="a.rs"]')).toBe("1");
    // A file made outside the app shows with no return of the focus.
    await mock("orca_files_list", dirOf("", [["src", true], ["target", true], ["a.rs", false], ["b.log", false], ["new.rs", false]]));
    await browser.waitUntil(async () => (await names()).includes("new.rs"), { timeoutMsg: "the new file never showed" });
    // The text changed outside the app: it takes the place of the one shown, and the caret stays.
    await setCaret(3);
    const read = await mock("orca_file_read", text("fn main() {}\n// outside\n", "sig-2"));
    await waitForText("fn main() {}\n// outside\n");
    expect((await callsOf(read))[0]).toEqual({ path: "/work/example-app", relative: "a.rs", environment: null });
    expect(await caretOffset()).toBe(3);
    expect(await dirtyMarks()).toBe(0);
    // Typing that is not saved yet: the file is not read, and the text stays.
    await type("x");
    expect(await dirtyMarks()).toBe(1);
    const later = await mock("orca_file_read", text("other\n", "sig-3"));
    // A read of the tree that fails keeps the rows and says nothing.
    await mock("orca_files_list", rejects("Orca に接続できません"));
    await browser.pause(350);
    expect(await callsOf(later)).toEqual([]);
    await waitForText("fn main() {}\n// outside\nx");
    expect(await count("#orca-files-tree .orca-file-note.fail")).toBe(0);
    expect(await names()).toContain("new.rs");
    await expect($(CARDS)).not.toExist();
  });

  it("reads the file shown again by the clock with the file pane hidden, in the rich view and in the source, and does not read the tree meanwhile (A-18, issue #1329)", async () => {
    await openFiles({ ...timers({ orcaClock: 250 }), editor_settings: { autosaveMs: 60000 } });
    await openMarkdown("# 前\n\n本文\n");
    expect(await rich("h1")).toEqual(["前"]);
    await filesToggle().click();
    await expect($("#orca-files")).not.toBeDisplayed();
    const tree = await mock("orca_files_list", dirOf("", [["only-on-disk.rs", false]]));
    // The rich view follows the disk with no file pane.
    const next = "# 後\n\n本文\n";
    const [, , read] = await mocks({ markdown_split: parts(next), markdown_patch: patched(next), orca_file_read: text(next, "sig-2", "markdown") });
    await browser.waitUntil(async () => (await rich("h1")).join() === "後", { timeoutMsg: "the rich view never followed the disk" });
    expect((await callsOf(read))[0]).toEqual({ path: "/work/example-app", relative: "a.rs", environment: null });
    // The source follows it too.
    await modeButton("ソース").click();
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "true");
    await mock("orca_file_read", text("# 三\n", "sig-3", "markdown"));
    await waitForText("# 三\n");
    // Two more periods: the tree is not read while the pane is hidden.
    await browser.pause(600);
    expect(await callsOf(tree)).toEqual([]);
    await expect($(CARDS)).not.toExist();
  });

  it("reads the diff shown and the history shown again by the clock: a diff that changed is drawn in place, the same commits are not drawn again, and a new commit comes to the top with the chosen commit kept (A-24, A-27)", async () => {
    await openFiles(historyFixtures(timers({ orcaClock: 1000 })));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_file_diff", diffOfA());
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("差分を表示");
    await waitForCount(".orca-diff-rows .odf-row", 7);
    // The file changed outside the app: the rows follow with no press of the reload button.
    const diff = await mock("orca_file_diff", many());
    await waitForCount(".orca-diff-rows .odf-row", 200);
    expect((await callsOf(diff))[0]).toEqual({ path: "/work/example-app", relative: "a.rs", environment: null });
    await expect($(CARDS)).not.toExist();
    // The history: the same first commits keep the rows that were drawn.
    await paneMode("履歴").click();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await commitRow(3).click();
    await waitForCount("#orca-history-files .orca-hfile", 2);
    await markNode(`#orca-history-list .orca-commit[data-id="${commitId(3)}"]`);
    const same = await mock("orca_git_history", page(3, 1, false));
    expect((await waitForCalls(same))[0]).toEqual({ path: "/work/example-app", limit: 50, skip: 0, historyToken: null, environment: null });
    await settle();
    expect(await marked(`#orca-history-list .orca-commit[data-id="${commitId(3)}"]`)).toBe("1");
    // A commit made outside the app comes to the top, and the chosen commit stays chosen with its files.
    await mock("orca_git_history", page(4, 1, false));
    await waitForCount("#orca-history-list .orca-commit", 4);
    expect(await textsOf("#orca-history-list .orca-commit-subject")).toEqual(["Commit 4", "Commit 3", "Commit 2", "Commit 1"]);
    await expect(commitRow(3)).toHaveAttribute("aria-pressed", "true");
    expect(await count("#orca-history-files .orca-hfile")).toBe(2);
  });

  it("reads the tree and the file shown again at once when the list of Orca shows another branch for the worktree, with no switch from the app (A-25)", async () => {
    await openFiles(branchFixtures());
    await openA();
    const list = await mock("orca_files_list", dirOf("", [["a.rs", false], ["only-c.rs", false]]));
    const read = await mock("orca_file_read", text("fn c() {}\n", "sig-c"));
    // The branch was switched in a terminal: the next read of the list says so (showing the screen again reads it here).
    await mock("orca_overview", onFeatC());
    await showAgain();
    await expect(branchButton()).toHaveText("feat/c");
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await browser.waitUntil(async () => (await names()).join() === "a.rs,only-c.rs", { timeoutMsg: "the tree of the new branch never showed" });
    await waitForText("fn c() {}\n");
    expect((await callsOf(read))[0]).toEqual({ path: "/work/example-app", relative: "a.rs", environment: null });
    expect(await callsOf("orca_switch_branch")).toEqual([]);
  });

  it("shows the new branch in the heading of a saved environment, whose list is streamed: after a switch from the app without a second read of the tree, and after a switch made outside it with the tree read again (A-25, A-12)", async () => {
    const studioOnly = { target: "Studio", environments: ["Studio"] };
    // What the stream sends once Rust has read the worktrees again: example-app on `gitBranch`.
    const listOn = (gitBranch: string) =>
      streamList([orcaRow("example-app", "feat/c", "Write the docs", { minutes: 2 }), ...sample().slice(1)], [orcaWorktree("example-app", "feat/c", { gitBranch }), orcaWorktree("example-api", "main")]);
    await openOrca(orcaOverview([], [], studioOnly), { orca_files_list: root(), orca_files_ignored: rootIgnored, ...branchFixtures() });
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees()));
    await selectProject("example-app");
    await expect(selectedTab()).toBeDisplayed();
    await filesToggle().click();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await expect(branchButton()).toHaveText("feat/a");
    await branchButton().click();
    await waitForCount(".orca-dest-pop .orca-branch-row", 5);
    const files = await mock("orca_files_list", root());
    const overview = await mock("orca_overview", orcaOverview([], [], studioOnly));
    await branchPick("local", "feat/c").click();
    // Rust switches, and tells the stream to read the worktrees again (unit tests); the screen reads the tree once and asks for no list.
    expect(await waitForCalls("orca_switch_branch")).toEqual([{ path: "/work/example-app", kind: "local", name: "feat/c", environment: "Studio" }]);
    await waitForCalls(files);
    await sendStream(listOn("feat/c"));
    await expect(branchButton()).toHaveText("feat/c");
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/c");
    await settle();
    expect(await callsOf(files)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: "Studio" }]);
    expect(await callsOf(overview)).toEqual([]);
    // A switch made outside the app comes with the next list of the stream: the heading follows, and the tree is read again.
    const again = await mock("orca_files_list", dirOf("", [["only-d.rs", false]]));
    await sendStream(listOn("feat/d"));
    await expect(branchButton()).toHaveText("feat/d");
    expect(await waitForCalls(again)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: "Studio" }]);
    await browser.waitUntil(async () => (await names()).join() === "only-d.rs", { timeoutMsg: "the tree of the new branch never showed" });
    expect(await callsOf("orca_switch_branch")).toHaveLength(1);
  });

  // A-12, A-18, A-24: where the list is streamed (a saved environment that is the target), the disk of the worktrees that the screen shows is watched (`orca_stream_files`), and a change that Orca tells is read again at once.
  describe("the watch of the disk", () => {
    const WORK = "/work/example-app";
    const channelCalls = (command: string) =>
      browser.execute((c) => ((window as unknown as { __e2e_calls__: Record<string, { channel?: unknown }[]> }).__e2e_calls__[c] ?? []).map((call) => ({ ...call, channel: !!call.channel })), command);
    const changed = (...paths: string[]) => sendFiles({ kind: "changed", paths, directories: [] });
    // The app with Studio as the target and its list streamed, the example-app project selected and the file pane open with its root read.
    async function openStreamed(fixtures: Record<string, unknown> = {}, rows = 4) {
      await openOrca(orcaOverview([], [], { target: "Studio", environments: ["Studio"] }), { orca_terminal_read: ["$"], orca_files_list: root(), orca_files_ignored: rootIgnored, editor_settings: { autosaveMs: 60000 }, ...fixtures });
      await waitForCalls("orca_stream_open");
      await sendStream(streamList(sample(), worktrees()));
      await selectProject("example-app");
      await expect(selectedTab()).toBeDisplayed();
      await filesToggle().click();
      await waitForCount("#orca-files-tree .orca-file", rows);
    }

    it("watches the worktree of the tree and of the file shown once, lets it go when the screen is left, and again when no tab and no tree shows it (A-18, A-12)", async () => {
      await openStreamed();
      const [first] = await waitForCalls("orca_stream_files");
      expect(first).toMatchObject({ environment: "Studio", path: WORK });
      expect((await channelCalls("orca_stream_files"))[0].channel).toBe(true);
      await openA();
      // The same worktree is watched once, whatever shows it; the tree hidden, the file still shows it.
      await filesToggle().click();
      await expect($("#orca-files")).not.toBeDisplayed();
      await settle();
      expect(await callsOf("orca_stream_files")).toHaveLength(1);
      expect(await callsOf("orca_stream_files_close")).toEqual([]);
      // The screen is left: nothing shows the worktree, and it is let go with the generation it was watched with.
      await $("#nav-mail").click();
      expect(await waitForCalls("orca_stream_files_close")).toEqual([{ environment: "Studio", path: WORK, generation: (first as { generation: number }).generation }]);
      await $("#nav-orca").click();
      const [, second] = await waitForCalls("orca_stream_files", 2);
      expect(second).toMatchObject({ environment: "Studio", path: WORK });
      expect((second as { generation: number }).generation).not.toBe((first as { generation: number }).generation);
      // The last tab that shows the worktree is closed.
      await tabOf("file:1").$(".orca-tab-close").click();
      expect(await waitForCalls("orca_stream_files_close", 2)).toHaveLength(2);
    });

    it("reads the file shown again at once for a change that names it or that no path of the worktree can be matched with, and by the clock only while the watch is not ready (A-18)", async () => {
      await openStreamed(timers({ orcaClock: 250 }));
      await openA();
      await filesToggle().click();
      await expect($("#orca-files")).not.toBeDisplayed();
      await waitForCalls("orca_stream_files");
      // The watch is not ready: the clock reads the file.
      await mock("orca_file_read", text("by the clock\n", "sig-2"));
      await waitForText("by the clock\n");
      // Ready: everything shown is read once, and the clock reads no more.
      const read = await mock("orca_file_read", text("at ready\n", "sig-3"));
      await sendFiles({ kind: "ready" });
      await waitForText("at ready\n");
      expect((await callsOf(read))[0]).toEqual({ path: WORK, relative: "a.rs", environment: "Studio" });
      await settle();
      const after = (await callsOf(read)).length;
      await browser.pause(600);
      expect(await callsOf(read)).toHaveLength(after);
      // A change that names another file leaves it alone.
      await mock("orca_file_read", text("after a change\n", "sig-4"));
      await changed(`${WORK}/other.rs`);
      await settle();
      await waitForText("at ready\n");
      // One that names it reads it at once (the clock is a second away at the longest, so the wait is no clock's).
      await changed(`${WORK}/other.rs`, `${WORK}/a.rs`);
      await waitForText("after a change\n");
      // A path that is not under the worktree (Orca named the real path of a link) cannot be matched: every file of the worktree is read.
      await mock("orca_file_read", text("by the real path\n", "sig-5"));
      await changed("/private/work/example-app/a.rs");
      await waitForText("by the real path\n");
      // A folder that is named (or a deleted path, which may have been one) reaches every file under it.
      await mock("orca_file_read", text("under a folder\n", "sig-6"));
      await sendFiles({ kind: "changed", paths: [`${WORK}/gone`], directories: [WORK] });
      await waitForText("under a folder\n");
      // The end of the watch gives the file back to the clock.
      await sendFiles({ kind: "ended", message: "" });
      await mock("orca_file_read", text("by the clock again\n", "sig-7"));
      await waitForText("by the clock again\n");
    });

    it("reads the diff shown at once for a change that names its file and not for another, and by the clock as well while the watch is ready (A-24)", async () => {
      await openStreamed(timers({ orcaClock: 1000 }));
      await mock("orca_file_diff", diffOfA());
      expect(await rightClickRow("a.rs")).toBe(true);
      await pickItem("差分を表示");
      await waitForCount(".orca-diff-rows .odf-row", 7);
      await waitForCalls("orca_stream_files");
      await sendFiles({ kind: "ready" });
      // A change that names another file leaves it alone, and one that names its file reads it at once.
      const diff = await mock("orca_file_diff", many());
      await changed(`${WORK}/b.log`);
      await settle();
      expect(await callsOf(diff)).toEqual([]);
      await changed(`${WORK}/a.rs`);
      await waitForCount(".orca-diff-rows .odf-row", 200);
      expect((await callsOf(diff))[0]).toEqual({ path: WORK, relative: "a.rs", environment: "Studio" });
      // A commit moves HEAD and Orca says nothing: the clock reads the diff all the same.
      await mock("orca_file_diff", diffOfA());
      await waitForCount(".orca-diff-rows .odf-row", 7);
    });

    it("reads the tree again at once for a change, and by the clock only while the watch is not ready (A-18)", async () => {
      await openStreamed(timers({ orcaClock: 250 }));
      await waitForCalls("orca_stream_files");
      // Not ready: the clock reads the tree.
      await mock("orca_files_list", dirOf("", [["by-clock.rs", false]]));
      await browser.waitUntil(async () => (await names()).join() === "by-clock.rs", { timeoutMsg: "the clock never read the tree" });
      await sendFiles({ kind: "ready" });
      await settle();
      // Ready: the clock leaves the tree, and a change reads it.
      const tree = await mock("orca_files_list", dirOf("", [["by-watch.rs", false]]));
      await browser.pause(600);
      expect(await callsOf(tree)).toEqual([]);
      expect(await names()).toEqual(["by-clock.rs"]);
      await changed(`${WORK}/by-watch.rs`);
      await browser.waitUntil(async () => (await names()).join() === "by-watch.rs", { timeoutMsg: "the change never read the tree" });
      expect((await callsOf(tree))[0]).toEqual({ path: WORK, dir: "", ignored: false, environment: "Studio" });
      await expect($(CARDS)).not.toExist();
    });

    it("asks the marks of the folders that were read by the clock while the watch is ready, with no read of the folders, so that a commit made outside the app clears them (A-39)", async () => {
      await openStreamed({ ...timers({ orcaClock: 250 }), orca_files_changes: [change("src", "changed")] });
      await waitForCalls("orca_stream_files");
      await sendFiles({ kind: "ready" });
      const mark = () => browser.execute(() => document.querySelector<HTMLElement>('.orca-file[data-path="src"]')?.dataset.change ?? null);
      await browser.waitUntil(async () => (await mark()) === "changed", { timeoutMsg: "the folder never got its mark" });
      await settle();
      // A commit outside the app: Orca tells nothing, and the answer of git has no difference.
      const list = await mock("orca_files_list", holds);
      const asked = await mock("orca_files_changes", []);
      await browser.waitUntil(async () => (await mark()) === null, { timeoutMsg: "the clock never cleared the mark" });
      expect(((await callsOf(asked)) as { path: string; paths: string[]; environment: string }[])[0]).toEqual({ path: WORK, paths: ["src", "target", "a.rs", "b.log"], environment: "Studio" });
      expect(await callsOf(list)).toEqual([]);
    });

    it("asks the marks by the clock again only after the question before it was answered, so that a slow git is not asked over again (A-18, A-39)", async () => {
      await openStreamed({ ...timers({ orcaClock: 250 }), orca_files_changes: [change("src", "changed")] });
      await waitForCalls("orca_stream_files");
      await sendFiles({ kind: "ready" });
      const mark = () => browser.execute(() => document.querySelector<HTMLElement>('.orca-file[data-path="src"]')?.dataset.change ?? null);
      await browser.waitUntil(async () => (await mark()) === "changed", { timeoutMsg: "the folder never got its mark" });
      const asked = await mock("orca_files_changes", holds);
      await waitForCalls(asked);
      // Several periods pass with the first question unanswered: no second one is asked.
      await browser.pause(750);
      expect((await callsOf(asked)).length).toBe(1);
      await release(asked, []);
      await browser.waitUntil(async () => (await mark()) === null, { timeoutMsg: "the answer never cleared the mark" });
      // Answered: the next period asks again.
      await waitForCalls(asked, 2);
    });

    it("reads of the tree only the folders that hold a path that changed or lie above it, not those in an ignored folder, and the changes of one second together (A-18)", async () => {
      await openStreamed(timers({ orcaWatch: 500 }));
      await waitForCalls("orca_stream_files");
      await sendFiles({ kind: "ready" });
      await settle();
      // The folder src is open, and so is target, which the list marked as ignored.
      await mock("orca_files_list", dirOf("src", [["lib.rs", false]]));
      await row("src").click();
      await waitForCount("#orca-files-tree .orca-file", 5);
      await mock("orca_files_list", dirOf("target", [["debug", true, true]]));
      await row("target").click();
      await waitForCount("#orca-files-tree .orca-file", 6);
      const entries = dirOf("src", [["lib.rs", false], ["new.rs", false]]);
      const list = await mock("orca_files_list", entries);
      const folders = async () => (await callsOf(list)).map((call) => (call as { dir: string }).dir).sort();
      // A change in an ignored folder reads nothing, the folders above it either.
      await changed(`${WORK}/target/x.o`);
      await browser.pause(600);
      expect(await callsOf(list)).toEqual([]);
      // A change in a folder that was never read reads the nearest folders above it that were read: here the root.
      await changed(`${WORK}/other/deep.rs`);
      await waitForCalls(list);
      await browser.pause(600);
      expect(await folders()).toEqual([""]);
      // A change in a folder that was read reads that folder and the folders above it.
      await mock("orca_files_list", entries);
      await changed(`${WORK}/src/new.rs`);
      await waitForCalls(list, 2);
      expect(await folders()).toEqual(["", "src"]);
      // The changes that come in the next second wait and are read together, each folder once.
      await changed(`${WORK}/x.rs`);
      await changed(`${WORK}/src/y.rs`, `${WORK}/src/z.rs`);
      await browser.pause(150);
      expect(await folders()).toEqual(["", "src"]);
      await waitForCalls(list, 4);
      await browser.pause(300);
      expect(await folders()).toEqual(["", "", "src", "src"]);
    });

    it("reads the root for a file that changed in an open folder or in a folder never read, so that the row of the folder gets its mark (A-18, A-39)", async () => {
      await openStreamed(timers({ orcaWatch: 100 }));
      await waitForCalls("orca_stream_files");
      await sendFiles({ kind: "ready" });
      await settle();
      const mark = () => browser.execute(() => document.querySelector<HTMLElement>('.orca-file[data-path="src"]')?.dataset.change ?? null);
      // The folder src is closed and was never read: a file deep in it changes, and the root is read, with the question of its marks.
      const list = await mock("orca_files_list", root());
      const asked = await mock("orca_files_changes", [change("src", "changed")]);
      await changed(`${WORK}/src/deep/x.rs`);
      await waitForCalls(list);
      await browser.waitUntil(async () => (await mark()) === "changed", { timeoutMsg: "the closed folder never got its mark" });
      expect(await callsOf(list)).toEqual([{ path: WORK, dir: "", ignored: false, environment: "Studio" }]);
      expect(((await callsOf(asked)) as { paths: string[] }[])[0].paths).toContain("src");
      // The folder src is open and read: a file in it changes, and src and the root are read, so the mark of src is asked again and goes.
      await mock("orca_files_list", dirOf("src", [["lib.rs", false]]));
      await row("src").click();
      await waitForCount("#orca-files-tree .orca-file", 5);
      const again = await mock("orca_files_list", holds);
      await mock("orca_files_changes", []);
      await changed(`${WORK}/src/lib.rs`);
      // The root is read first, alone, and then src.
      await waitForCalls(again);
      await release(again, root());
      await waitForCalls(again, 2);
      await release(again, dirOf("src", [["lib.rs", false]]));
      expect((await callsOf(again)).map((call) => (call as { dir: string }).dir)).toEqual(["", "src"]);
      await browser.waitUntil(async () => (await mark()) === null, { timeoutMsg: "the mark of the folder never went" });
    });

    it("reads by the clock a file under node_modules and the tree while a folder of node_modules is open, though the watch is ready (A-18)", async () => {
      await openStreamed({ ...timers({ orcaClock: 1000 }), orca_files_list: dirOf("", [["node_modules", true, true], ["a.rs", false]]), editor_settings: { autosaveMs: 60000 } }, 2);
      await waitForCalls("orca_stream_files");
      await mock("orca_files_list", dirOf("node_modules", [["x.js", false]]));
      await row("node_modules").click();
      await waitForCount("#orca-files-tree .orca-file", 3);
      await mock("orca_file_read", text("in node_modules\n", "sig-1"));
      await doublePress("node_modules/x.js");
      await waitForText("in node_modules\n");
      await sendFiles({ kind: "ready" });
      await settle();
      // Orca watches nothing in it, so the clock reads the tree and the file all the same.
      const list = await mock("orca_files_list", dirOf("node_modules", [["x.js", false]]));
      await mock("orca_file_read", text("by the clock\n", "sig-2"));
      await waitForText("by the clock\n");
      await waitForCalls(list);
    });

    it("watches nothing where the list is not streamed, and reads the file by the clock (A-18)", async () => {
      await openFiles({ ...timers({ orcaClock: 1000 }), editor_settings: { autosaveMs: 60000 } });
      await openA();
      await mock("orca_file_read", text("by the clock\n", "sig-2"));
      await waitForText("by the clock\n");
      expect(await callsOf("orca_stream_files")).toEqual([]);
    });
  });

  it("follows the selected tab's project in the file pane and database favorites when switching between projects in a persisted group (#1950)", async () => {
    const groups = [{ name: "feature-dev", color: "blue", projects: [{ environment: null, path: "/work/example-app" }, { environment: null, path: "/work/example-api" }] }];
    await openOrca(orcaOverview(sample(), worktrees()), {
      project_groups: groups,
      orca_files_list: root(),
      orca_files_ignored: rootIgnored,
      database_connections: [databaseProfile("p1", "Example direct")],
      database_favorites: [],
    });
    await selectProject("example-app");
    await waitForCount(".orca-tabs .orca-tab", 2);
    await filesToggle().click();
    await expect($("#orca-files")).toBeDisplayed();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
    expect(await waitForCalls("orca_files_list")).toContainEqual({ path: "/work/example-app", dir: "", environment: null, ignored: false });
    // Switch to example-api's tab in the 2nd row: file tree follows example-api.
    const apiList = await mock("orca_files_list", dirOf("", [["api.rs", false]]));
    await tabOf(claudeTab("example-api")).$(".orca-tab-btn").click();
    await expect($("#orca-files-title")).toHaveText("example-api ・ main");
    expect(await waitForCalls(apiList)).toEqual([{ path: "/work/example-api", dir: "", environment: null, ignored: false }]);
    // Switch to Database mode and back to example-app's tab: database favorites follow the active tab's project.
    const favs = await mock("database_favorites", []);
    await $("#orca-files-mode-database").click();
    expect(await waitForCalls(favs)).toEqual([{ environment: null, project: "proj_example-api" }]);
    await tabOf(claudeTab("example-app")).$(".orca-tab-btn").click();
    expect(await waitForCalls(favs, 2)).toContainEqual({ environment: null, project: "proj_example-app" });
  });
});

// A-47: files dropped on the file pane from outside. Rust puts them (unit tests); here the screen is checked: the folder under the pointer, the question about a name that is taken, the limits and the cards, the progress, and what is asked of Rust.
describe("orca: drop on the file pane (A-47)", () => {
  const HERE = "/work/example-app";
  const dirOf = (dir: string, entries: [string, boolean][]): OrcaDir => ({
    entries: entries.map(([name, isDirectory]) => ({ name, path: dir === "" ? name : `${dir}/${name}`, isDirectory, ignored: false, icon: null })),
    total: entries.length,
  });
  const rootEntries: [string, boolean][] = [["src", true], ["target", true], ["a.rs", false]];
  const srcEntries: [string, boolean][] = [["lib", true], ["main.rs", false]];
  const rows = "#orca-files-tree .orca-file";
  const row = (path: string) => $(`${rows}[data-path="${path}"]`);
  const names = () => textsOf("#orca-files-tree .orca-file-name");
  const empty: GivenFile = { name: "empty.txt", type: "text/plain", base64: "" };
  const named = (name: string): GivenFile => ({ name, type: "text/plain", base64: btoa(name) });

  // The app with the file pane open, the root read and src open.
  async function openTree() {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_terminal_read: ["$"], orca_files_list: dirOf("", rootEntries), orca_files_ignored: [], orca_files_changes: [], editor_settings: { autosaveMs: 100 } });
    await selectProject("example-app");
    await filesToggle().click();
    await waitForCount(rows, 3);
    await mock("orca_files_list", dirOf("src", srcEntries));
    await row("src").click();
    await waitForCount(rows, 5);
    await mocks({ orca_drop_taken: [], orca_drop_file: "src/notes.txt", orca_drop_dir: null });
  }

  // A folder of a drop: its name, and what it holds (files and folders), which the page reads through `createReader`, two entries to a batch.
  type GivenDir = { dir: string; children: (GivenFile | GivenDir)[] };
  const folder = (dir: string, ...children: (GivenFile | GivenDir)[]): GivenDir => ({ dir, children });
  // An event of a drag from outside on the row of `where` (a path, or "empty" for the part of the tree under the rows), with the files; `dirs` are folders that go with them (the entries of the transfer). Answers whether the page cancelled the event and the drop effect it set.
  const fireOn = (kind: "dragover" | "dragleave" | "drop", where: string, files: GivenFile[] = [note], dirs: GivenDir[] = []) =>
    browser.execute(
      (k, w, given, folders, once) => {
        if (!window.__e2e_once__(once)) return null;
        type Given = { name: string; type: string; base64: string; bytes?: number };
        type Dir = { dir: string; children: (Given | Dir)[] };
        const fileOf = (g: Given) => new File([g.bytes === undefined ? Uint8Array.from(atob(g.base64), (c) => c.charCodeAt(0)) : new Uint8Array(g.bytes)], g.name, { type: g.type });
        const list = given.map(fileOf);
        const event = new Event(k, { bubbles: true, cancelable: true });
        const make = (g: Given | Dir): unknown => {
          if (!("dir" in g)) return { name: g.name, isDirectory: false, file: (ok: (f: File) => void) => ok(fileOf(g)) };
          let at = 0;
          return { name: g.dir, isDirectory: true, createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => { ok(g.children.slice(at, at + 2).map(make)); at += 2; } }) };
        };
        const items = folders.length === 0 ? undefined : [...folders.map((f) => ({ kind: "file", webkitGetAsEntry: () => make(f as Dir) })), ...given.map((g) => ({ kind: "file", webkitGetAsEntry: () => make(g) }))];
        const transfer = { files: list, items, types: ["Files"], dropEffect: "none", getData: () => "" };
        Object.defineProperty(event, "dataTransfer", { value: transfer });
        const target = w === "empty" ? document.getElementById("orca-files-tree")! : document.querySelector(`.orca-file[data-path="${w}"]`)!;
        return { cancelled: !target.dispatchEvent(event), effect: transfer.dropEffect };
      },
      kind,
      where,
      files,
      dirs,
      onceId(),
    );
  const dropMark = () =>
    browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-files-tree [data-drop], #orca-files-tree[data-drop]")].map((e) => e.dataset.path ?? "[tree]"));
  const drop = async (where: string, files?: GivenFile[], dirs?: GivenDir[]) => {
    await fireOn("dragover", where, files, dirs);
    await fireOn("drop", where, files, dirs);
  };
  // Waits until the drop that was on its way has ended: a drag over the tree is taken again (a drop that is made before is not taken).
  const idle = () => browser.waitUntil(async () => (await fireOn("dragover", "empty"))?.effect === "copy", { timeoutMsg: "the drop never ended" });
  const question = () => $(".orca-drop-pop");
  // Presses a button of the question; the next question, when the drop has one, comes in its place.
  const answer = (label: string) => question().$(`button=${label}`).click();

  it("marks the folder of the row under a dragged file, the folder that holds a file's row, and the tree for the empty part, and clears the mark when the drag leaves", async () => {
    await openTree();
    expect(await fireOn("dragover", "src")).toEqual({ cancelled: true, effect: "copy" });
    expect(await dropMark()).toEqual(["src"]);
    await fireOn("dragover", "src/main.rs");
    expect(await dropMark()).toEqual(["src"]);
    await fireOn("dragover", "a.rs");
    expect(await dropMark()).toEqual(["[tree]"]);
    await fireOn("dragover", "target");
    expect(await dropMark()).toEqual(["target"]);
    await fireOn("dragleave", "target");
    expect(await dropMark()).toEqual([]);
    expect(await callsOf("orca_drop_taken")).toEqual([]);
  });

  it("puts a file dropped on a folder's row in that folder, with no question when the name is free, and reads the folder again", async () => {
    await openTree();
    const list = await mock("orca_files_list", dirOf("src", [...srcEntries, ["notes.txt", false]]));
    await drop("src");
    expect(await waitForCalls("orca_drop_taken")).toEqual([{ path: HERE, dir: "src", names: ["notes.txt"], environment: null }]);
    expect(await waitForCalls("orca_drop_file")).toEqual([{ path: HERE, dir: "src", name: "notes.txt", data: note.base64, onTaken: "copy", environment: null }]);
    expect(await waitForCalls(list)).toEqual([{ path: HERE, dir: "src", ignored: false, environment: null }]);
    await waitForCount(rows, 6);
    expect(await names()).toEqual(["src", "lib", "main.rs", "notes.txt", "target", "a.rs"]);
    await expect(question()).not.toExist();
    await expect($(CARDS)).not.toExist();
    await expect($("#orca-drop")).not.toBeDisplayed();
    expect(await dropMark()).toEqual([]);
  });

  it("puts a file dropped on a file's row in the folder that holds it, and one dropped on the empty part in the worktree's own folder", async () => {
    await openTree();
    await drop("src/main.rs");
    expect((await waitForCalls("orca_drop_file"))[0]).toMatchObject({ dir: "src" });
    await idle();
    await mocks({ orca_files_list: dirOf("", rootEntries), orca_drop_taken: [], orca_drop_file: "notes.txt" });
    await drop("empty");
    expect((await waitForCalls("orca_drop_file"))[0]).toMatchObject({ path: HERE, dir: "", name: "notes.txt" });
    expect(await callsOf("orca_drop_taken")).toEqual([{ path: HERE, dir: "", names: ["notes.txt"], environment: null }]);
  });

  it("puts a file of no bytes", async () => {
    await openTree();
    await drop("src", [empty, note]);
    expect(await waitForCalls("orca_drop_file", 2)).toEqual([
      { path: HERE, dir: "src", name: "empty.txt", data: "", onTaken: "copy", environment: null },
      { path: HERE, dir: "src", name: "notes.txt", data: note.base64, onTaken: "copy", environment: null },
    ]);
    await expect($(CARD)).not.toExist();
  });

  it("leaves out a .DS_Store inside a dropped folder, at any depth, and one dropped by itself with other files", async () => {
    await openTree();
    const tree = folder("photos", named(".DS_Store"), named("a.jpg"), folder("2026", named(".DS_Store"), named("b.jpg")));
    await drop("src", [named(".DS_Store"), note], [tree]);
    expect(await waitForCalls("orca_drop_taken")).toEqual([{ path: HERE, dir: "src", names: ["notes.txt", "photos"], environment: null }]);
    expect((await waitForCalls("orca_drop_file", 3)).map((c) => [(c as { dir: string }).dir, (c as { name: string }).name])).toEqual([
      ["src/photos", "a.jpg"],
      ["src/photos/2026", "b.jpg"],
      ["src", "notes.txt"],
    ]);
    await idle();
    expect(await callsOf("orca_drop_file")).toHaveLength(3);
    await expect($(CARD)).not.toExist();
  });

  it("puts nothing and asks nothing for a .DS_Store dropped by itself", async () => {
    await openTree();
    await drop("src", [named(".DS_Store")]);
    await settle();
    expect(await callsOf("orca_drop_taken")).toEqual([]);
    expect(await callsOf("orca_drop_dir")).toEqual([]);
    expect(await callsOf("orca_drop_file")).toEqual([]);
    await expect($(CARD)).not.toExist();
  });

  it("makes the folders of a dropped folder before its files go, and puts the files in the same layout (the batches of the reader, and an empty folder, are read through)", async () => {
    await openTree();
    const made = await mock("orca_drop_dir", holds);
    const tree = folder("photos", named("a.jpg"), folder("2026", named("b.jpg"), folder("empty")), named("c.jpg"));
    await drop("src", [note], [tree]);
    // The names the drop puts in the folder itself: the file, and the folder (so that one that is there is known). The folder is new, so nothing is asked of what is in it.
    expect(await waitForCalls("orca_drop_taken")).toEqual([{ path: HERE, dir: "src", names: ["notes.txt", "photos"], environment: null }]);
    // The folder that holds no other folder of the drop is made (the folders on the way with it), and no file goes before.
    expect(await waitForCalls(made)).toEqual([{ path: HERE, dir: "src/photos/2026/empty", environment: null }]);
    await settle();
    expect(await callsOf("orca_drop_file")).toEqual([]);
    await release(made, null);
    expect((await waitForCalls("orca_drop_file", 4)).map((c) => [(c as { dir: string }).dir, (c as { name: string }).name])).toEqual([
      ["src/photos", "a.jpg"],
      ["src/photos/2026", "b.jpg"],
      ["src/photos", "c.jpg"],
      ["src", "notes.txt"],
    ]);
    await expect($(CARD)).not.toExist();
    await expect($("#orca-drop")).not.toBeDisplayed();
  });

  it("makes a folder of the drop that holds no file, and shows no file count for it", async () => {
    await openTree();
    const made = await mock("orca_drop_dir", holds);
    await drop("src", [], [folder("none", folder("deeper"))]);
    await waitForCalls(made);
    await expect($("#orca-drop")).toBeDisplayed();
    await expect($("#orca-drop-count")).toHaveText("0 / 0");
    await release(made, null);
    await expect($("#orca-drop")).not.toBeDisplayed();
    expect(await callsOf(made)).toEqual([{ path: HERE, dir: "src/none/deeper", environment: null }]);
    expect(await callsOf("orca_drop_file")).toEqual([]);
    await expect($(CARD)).not.toExist();
  });

  it("puts a dropped folder together with a folder of that name that is there, and asks only about the files of it whose names are taken, naming their folder", async () => {
    await openTree();
    const asked = await mock("orca_drop_taken", holds);
    await drop("src", [], [folder("lib", named("a.rs"), folder("inner", named("b.rs")))]);
    // The folder 'lib' is there: the files of each folder of the drop are asked after it, the ones of 'lib' itself first.
    expect(await waitForCalls(asked)).toEqual([{ path: HERE, dir: "src", names: ["lib"], environment: null }]);
    await release(asked, ["lib"]);
    await waitForCalls(asked, 2);
    await release(asked, ["a.rs"]);
    await waitForCalls(asked, 3);
    await release(asked, []);
    // The names asked of 'src/lib' are its file and the folder of the drop directly under it.
    expect(await callsOf(asked)).toEqual([
      { path: HERE, dir: "src", names: ["lib"], environment: null },
      { path: HERE, dir: "src/lib", names: ["a.rs", "inner"], environment: null },
      { path: HERE, dir: "src/lib/inner", names: ["b.rs"], environment: null },
    ]);
    await expect(question()).toHaveText(expect.stringContaining("a.rs は src/lib/ にもうあります。"));
    await expect(question()).not.toHaveText(expect.stringContaining("残りの"));
    await answer("上書き");
    const calls = (await waitForCalls("orca_drop_file", 2)) as { dir: string; name: string; onTaken: string }[];
    expect(calls.map((c) => [c.dir, c.name, c.onTaken])).toEqual([["src/lib", "a.rs", "overwrite"], ["src/lib/inner", "b.rs", "copy"]]);
    expect(await callsOf("orca_drop_dir")).toEqual([{ path: HERE, dir: "src/lib/inner", environment: null }]);
  });

  it("puts nothing and says so on a card when a dropped folder has the name of a file that is there, before any question", async () => {
    await openTree();
    await mock("orca_drop_taken", ["notes.txt", "main.rs"]);
    await drop("src", [note], [folder("main.rs")]);
    await expect($(CARD)).toHaveText("main.rs と同じ名前のファイルが置き先にあるので、何も置きません");
    await settle();
    await expect(question()).not.toExist();
    expect(await callsOf("orca_drop_dir")).toEqual([]);
    expect(await callsOf("orca_drop_file")).toEqual([]);
    await idle();
  });

  it("stops the same way when a folder inside a dropped folder has the name of a file in the folder that is there", async () => {
    await openTree();
    const asked = await mock("orca_drop_taken", holds);
    await drop("src", [], [folder("lib", folder("deep"))]);
    await waitForCalls(asked);
    await release(asked, ["lib"]);
    await waitForCalls(asked, 2);
    expect(await callsOf(asked)).toEqual([
      { path: HERE, dir: "src", names: ["lib"], environment: null },
      { path: HERE, dir: "src/lib", names: ["deep"], environment: null },
    ]);
    await mock("orca_files_list", dirOf("src/lib", [["deep", false]]));
    await release(asked, ["deep"]);
    await expect($(CARD)).toHaveText("lib/deep と同じ名前のファイルが置き先にあるので、何も置きません");
    await settle();
    expect(await callsOf("orca_drop_dir")).toEqual([]);
    expect(await callsOf("orca_drop_file")).toEqual([]);
  });

  it("asks nothing under a dropped folder whose name is a file there, even with files inside it", async () => {
    await openTree();
    await mock("orca_files_list", dirOf("src", [["lib", false], ["main.rs", false]]));
    const asked = await mock("orca_drop_taken", holds);
    await drop("src", [], [folder("lib", named("a.rs"))]);
    await waitForCalls(asked);
    await release(asked, ["lib"]);
    await expect($(CARD)).toHaveText("lib と同じ名前のファイルが置き先にあるので、何も置きません");
    await settle();
    expect(await callsOf(asked)).toEqual([{ path: HERE, dir: "src", names: ["lib"], environment: null }]);
    expect(await callsOf("orca_drop_dir")).toEqual([]);
    expect(await callsOf("orca_drop_file")).toEqual([]);
  });

  it("asks nothing under a folder inside a dropped folder whose name is a file there, even with files inside it", async () => {
    await openTree();
    const asked = await mock("orca_drop_taken", holds);
    await drop("src", [], [folder("lib", folder("deep", named("x.txt")))]);
    await waitForCalls(asked);
    await release(asked, ["lib"]);
    await waitForCalls(asked, 2);
    await mock("orca_files_list", dirOf("src/lib", [["deep", false]]));
    await release(asked, ["deep"]);
    await expect($(CARD)).toHaveText("lib/deep と同じ名前のファイルが置き先にあるので、何も置きません");
    await settle();
    expect(await callsOf(asked)).toEqual([
      { path: HERE, dir: "src", names: ["lib"], environment: null },
      { path: HERE, dir: "src/lib", names: ["deep"], environment: null },
    ]);
    expect(await callsOf("orca_drop_dir")).toEqual([]);
    expect(await callsOf("orca_drop_file")).toEqual([]);
  });

  it("offers no replace for a file whose name is a folder there, and still asks about it after 'replace' was answered for the rest", async () => {
    await openTree();
    await mock("orca_drop_taken", ["a.txt", "lib"]);
    await drop("src", [named("a.txt"), named("lib")]);
    await expect(question()).toHaveText(expect.stringContaining("a.txt は src/ にもうあります。"));
    expect(await textsOf(".orca-drop-pop button")).toEqual(["やめる", "別名で置く", "上書き"]);
    await question().$("input[type=checkbox]").click();
    await answer("上書き");
    await expect(question()).toHaveText(expect.stringContaining("lib は src/ にフォルダーとしてもうあります。"));
    expect(await textsOf(".orca-drop-pop button")).toEqual(["やめる", "別名で置く"]);
    await expect(question()).not.toHaveText(expect.stringContaining("残りの"));
    await answer("別名で置く");
    const calls = (await waitForCalls("orca_drop_file", 2)) as { name: string; onTaken: string }[];
    expect(calls.map((c) => [c.name, c.onTaken])).toEqual([["a.txt", "overwrite"], ["lib", "copy"]]);
  });

  it("counts the files inside a dropped folder against the limit, and puts nothing when they are over it", async () => {
    await openTree();
    await drop("src", [], [folder("many", ...Array.from({ length: 1001 }, (_, i) => named(`f${i}.txt`)))]);
    await expect($(CARD)).toHaveText("一度に置けるのは 1,000 ファイル、合計 200 MiB までです");
    await settle();
    expect(await callsOf("orca_drop_taken")).toEqual([]);
    expect(await callsOf("orca_drop_dir")).toEqual([]);
    expect(await callsOf("orca_drop_file")).toEqual([]);
  });

  it("leaves a file over 20 MiB inside a dropped folder with a card, and puts the rest of the folder", async () => {
    await openTree();
    await drop("src", [], [folder("media", huge, note)]);
    await expect($(CARD)).toHaveText("big.bin は 20 MiB を超えるので置けません");
    expect((await waitForCalls("orca_drop_file")).map((c) => [(c as { dir: string }).dir, (c as { name: string }).name])).toEqual([["src/media", "notes.txt"]]);
    expect(await callsOf("orca_drop_dir")).toEqual([{ path: HERE, dir: "src/media", environment: null }]);
  });

  it("asks about each file whose name is taken, and puts it as it is answered: replace, another name, or leave it", async () => {
    await openTree();
    await mock("orca_drop_taken", ["a.txt", "b.txt", "c.txt"]);
    await drop("src", [named("a.txt"), named("b.txt"), named("c.txt"), named("d.txt")]);
    await expect(question()).toBeDisplayed();
    await expect(question()).toHaveText(expect.stringContaining("a.txt は src/ にもうあります。"));
    // The checkbox for the rest is there, with the number of the files that are taken after this one.
    await expect(question()).toHaveText(expect.stringContaining("残りの 2 件も同じにする"));
    expect(await textsOf(".orca-drop-pop button")).toEqual(["やめる", "別名で置く", "上書き"]);
    // Nothing goes before the last answer.
    expect(await callsOf("orca_drop_file")).toEqual([]);
    await answer("上書き");
    await expect(question()).toHaveText(expect.stringContaining("b.txt は src/ にもうあります。"));
    await expect(question()).toHaveText(expect.stringContaining("残りの 1 件も同じにする"));
    await answer("やめる");
    await expect(question()).toHaveText(expect.stringContaining("c.txt は src/ にもうあります。"));
    await expect(question()).not.toHaveText(expect.stringContaining("残りの"));
    await answer("別名で置く");
    const calls = (await waitForCalls("orca_drop_file", 3)) as { name: string; onTaken: string }[];
    expect(calls.map((c) => [c.name, c.onTaken])).toEqual([["a.txt", "overwrite"], ["c.txt", "copy"], ["d.txt", "copy"]]);
  });

  it("answers the rest of the files that are taken the same way when 'the rest the same' is checked, and still puts the files whose names are free", async () => {
    await openTree();
    await mock("orca_drop_taken", ["a.txt", "b.txt"]);
    await drop("src", [named("a.txt"), named("free.txt"), named("b.txt")]);
    await expect(question()).toHaveText(expect.stringContaining("残りの 1 件も同じにする"));
    await question().$("input[type=checkbox]").click();
    await answer("上書き");
    const calls = (await waitForCalls("orca_drop_file", 3)) as { name: string; onTaken: string }[];
    expect(calls.map((c) => [c.name, c.onTaken])).toEqual([["a.txt", "overwrite"], ["free.txt", "copy"], ["b.txt", "overwrite"]]);
    await expect(question()).not.toExist();
  });

  it("leaves the rest that are taken when 'leave it' is answered for all, and Escape leaves the file in question", async () => {
    await openTree();
    await mock("orca_drop_taken", ["a.txt", "b.txt"]);
    await drop("src", [named("a.txt"), named("free.txt"), named("b.txt")]);
    await question().$("input[type=checkbox]").click();
    await answer("やめる");
    expect((await waitForCalls("orca_drop_file")).map((c) => (c as { name: string }).name)).toEqual(["free.txt"]);
    await idle();
    await mock("orca_drop_file", "src/notes.txt");
    await mock("orca_drop_taken", ["a.txt"]);
    await drop("src", [named("a.txt")]);
    await expect(question()).toBeDisplayed();
    await browser.keys("Escape");
    await expect(question()).not.toExist();
    await settle();
    expect(await callsOf("orca_drop_file")).toEqual([]);
  });

  it("names the worktree's own folder by the project in the question, and ends a question when the tree becomes another worktree's", async () => {
    await openTree();
    await mock("orca_files_list", dirOf("", rootEntries));
    await mock("orca_drop_taken", ["a.rs"]);
    await drop("empty", [named("a.rs")]);
    await expect(question()).toHaveText(expect.stringContaining("a.rs は example-app/ にもうあります。"));
    await selectProject("example-api");
    await expect(question()).not.toExist();
    await settle();
    expect(await callsOf("orca_drop_file")).toEqual([]);
  });

  it("shows the progress and a spinner on the folder's row while the files are put, takes no other drop meanwhile, and shows the rows as they are put", async () => {
    await openTree();
    const put = await mock("orca_drop_file", holds);
    const list = await mock("orca_files_list", dirOf("src", srcEntries));
    await drop("src", [named("one.txt"), named("two.txt")]);
    await waitForCalls(put);
    await expect($("#orca-drop")).toBeDisplayed();
    await expect($("#orca-drop-label")).toHaveText("src/ に置いています");
    await expect($("#orca-drop-count")).toHaveText("0 / 2");
    await expect($(`${rows}[data-path="src"] .spin`)).toExist();
    // Another drop is not taken: the cursor says so, and nothing is asked of Rust.
    expect(await fireOn("dragover", "target")).toEqual({ cancelled: true, effect: "none" });
    expect(await dropMark()).toEqual([]);
    await fireOn("drop", "target");
    await settle();
    expect(await callsOf("orca_drop_taken")).toHaveLength(1);
    // The first file is put: its row appears at once, while the second is on its way.
    await mock("orca_files_list", dirOf("src", [...srcEntries, ["one.txt", false]]));
    await release(put, "src/one.txt");
    await expect($("#orca-drop-count")).toHaveText("1 / 2");
    await waitForCount(rows, 6);
    expect(await names()).toContain("one.txt");
    await waitForCalls(put, 2);
    await release(put, "src/two.txt");
    await expect($("#orca-drop")).not.toBeDisplayed();
    await expect($(`${rows}[data-path="src"] .spin`)).not.toExist();
    expect(await callsOf(list)).not.toEqual([]);
    // The next drop is taken again.
    await mock("orca_drop_file", "src/notes.txt");
    expect(await fireOn("dragover", "target")).toEqual({ cancelled: true, effect: "copy" });
  });

  it("puts nothing and says so on a card when a drop holds more than 1,000 files", async () => {
    await openTree();
    await drop("src", Array.from({ length: 1001 }, (_, i) => named(`f${i}.txt`)));
    await expect($(CARD)).toHaveText("一度に置けるのは 1,000 ファイル、合計 200 MiB までです");
    await settle();
    expect(await callsOf("orca_drop_taken")).toEqual([]);
    expect(await callsOf("orca_drop_file")).toEqual([]);
  });

  it("leaves a file over 20 MiB with a card, and puts the others of the drop", async () => {
    await openTree();
    await drop("src", [huge, note]);
    await expect($(CARD)).toHaveText("big.bin は 20 MiB を超えるので置けません");
    expect(await waitForCalls("orca_drop_taken")).toEqual([{ path: HERE, dir: "src", names: ["notes.txt"], environment: null }]);
    expect((await waitForCalls("orca_drop_file")).map((c) => (c as { name: string }).name)).toEqual(["notes.txt"]);
  });

  it("shows the message of a file that Rust failed to put on a card, and stops there", async () => {
    await openTree();
    await mock("orca_drop_file", rejects("Orca がエラーを返しました（forbidden）"));
    await drop("src", [named("one.txt"), named("two.txt")]);
    await expect($(CARD)).toHaveText("Orca がエラーを返しました（forbidden）");
    await idle();
    expect(await callsOf("orca_drop_file")).toHaveLength(1);
    // A new drop is taken after the failure.
    await mock("orca_drop_file", "src/notes.txt");
    await drop("src");
    await waitForCalls("orca_drop_file");
  });

  it("shows the message of a worktree that takes no drop on a card, and puts nothing", async () => {
    await openTree();
    await mock("orca_drop_taken", rejects("SSH の接続先の worktree にはファイルを置けません"));
    await drop("src");
    await expect($(CARD)).toHaveText("SSH の接続先の worktree にはファイルを置けません");
    expect(await callsOf("orca_drop_file")).toEqual([]);
  });
});
