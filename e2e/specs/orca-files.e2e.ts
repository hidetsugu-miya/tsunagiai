
import type { MarkdownPatchResult } from "../../ts/bindings/MarkdownPatchResult";
import type { OrcaDeleted } from "../../ts/bindings/OrcaDeleted";
import type { OrcaSaved } from "../../ts/bindings/OrcaSaved";
import { callsOf, copiedTexts, count, fontSettings, holds, mock, mocks, onceId, orcaRow, orcaTerminal, orcaWorktree, rejects, release, settle, stubClipboard, textsOf, timers, waitForCalls, waitForCard, waitForCount, CARDS, CARD } from "../support";
import { blurEditor, charBoxes, claudeTab, CONTENT, editorText, filesToggle, openOrca, orcaOverview, pickItem, pressEnter, pressFold, pressTab, pressUnfold, sample, selectedTab, selectProject, setCaret, setText, studio, tabOf, tabTitles, typeIn, waitForText, worktrees, dirOf, doublePress, fileChange as change, fileDirtyMarks as dirtyMarks, fileNames as names, filePaneLayout as layout, filePaneNode as pane, fileRoot as root, fileRootIgnored as rootIgnored, fileRow as row, fileSaved as saved, fileStateText as stateText, fileText as text, focusBack, HERE, openOrcaA as openA, openOrcaFiles as openFiles, openOrcaFileWith as openFileWith, historyFixtures, modeButton, openMarkdown, paneMode, parts, patched, rich, rightClickRow, rightClickTab, startMarkdown } from "../orca-support";

describe("orca: files and editor (A-18)", () => {
  const claude = claudeTab("example-app");
  const zsh = "orca:term_example-app_zsh";
  const isIgnored = (path: string) => browser.execute((p) => document.querySelector<HTMLElement>(`.orca-file[data-path="${p}"]`)?.dataset.ignored, path);
  const gitLook = (path: string) =>
    browser.execute((p) => {
      const node = document.querySelector<HTMLElement>(`.orca-file[data-path="${p}"]`)!;
      const name = getComputedStyle(node.querySelector(".orca-file-name")!);
      const git = node.querySelector<HTMLElement>(".orca-file-git");
      const box = git?.getBoundingClientRect();
      const style = git === null ? null : getComputedStyle(git);
      return {
        change: node.dataset.change ?? null,
        name: name.color,
        weight: name.fontWeight,
        style: name.fontStyle,
        icon: getComputedStyle(node.querySelector(".orca-file-ic")!).color,
        background: getComputedStyle(node).backgroundColor,
        opacity: getComputedStyle(node).opacity,
        git: git === null || box === undefined || style === null ? null : { text: git.textContent, color: style.color, fill: style.backgroundColor, width: box.width, height: box.height, radius: style.borderRadius, fromEnd: node.getBoundingClientRect().right - box.right },
      };
    }, path);
  const WARN = "rgb(154, 91, 0)";
  const INS = "rgb(26, 127, 55)";
  const WHITE = "rgb(255, 255, 255)";
  const metaPress = (path: string) =>
    browser.execute(
      (p, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(`.orca-file[data-path="${p}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
      },
      path,
      onceId(),
    );
  const fileModeBoxes = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#orca-files-bar .orca-files-mode")]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, pressed: e.getAttribute("aria-pressed"), label: e.getAttribute("aria-label") };
        }),
    );
  const type = typeIn;

  it("draws the text of the editor with the family and size chosen in the settings (A-20), apart from the terminals", async () => {
    await openFiles({ font_settings: fontSettings({ editor: { family: "Menlo", size: 18 }, orcaWork: { family: null, size: 13 } }) });
    await openA();
    const area = () => browser.execute(() => ({ size: getComputedStyle(document.querySelector(".orca-edit-body .cm-line")!).fontSize, family: getComputedStyle(document.querySelector(".orca-edit-body .cm-line")!).fontFamily }));
    await browser.waitUntil(async () => (await area()).size === "18px", { timeoutMsg: "the editor never took the size" });
    expect((await area()).family).toContain("Menlo");
  });

  it("draws the heading of the editor with the family and size chosen for the work pane, and the text with those of the editor (A-20)", async () => {
    await openFiles({ font_settings: fontSettings({ orcaPane: { family: "Menlo", size: 21 } }) });
    await openA();
    const head = () => browser.execute(() => ({ size: getComputedStyle(document.querySelector(".orca-edit-head")!).fontSize, family: getComputedStyle(document.querySelector(".orca-edit-head")!).fontFamily }));
    // The heading is 12px of its own: 12 * 21 / 14.
    await browser.waitUntil(async () => (await head()).size === "18px", { timeoutMsg: "the heading never took the size" });
    expect((await head()).family).toContain("Menlo");
    expect(await browser.execute(() => getComputedStyle(document.querySelector(".orca-edit-body .cm-line")!).fontSize)).toBe("12.5px");
  });

  it("keeps the text of the tab bar, the tabs, the file pane's heading and the editor's heading inside their boxes at the largest size of the work pane (A-20)", async () => {
    await openFiles({ font_settings: fontSettings({ orcaPane: { family: null, size: 32 } }) });
    await openA();
    await browser.waitUntil(async () => (await browser.execute(() => getComputedStyle(document.getElementById("orca-work")!).fontSize)) === "32px", { timeoutMsg: "the work pane never took the size" });
    const outside = await browser.execute(() => {
      const pairs: [string, string][] = [
        [".orca-tabbar", ".orca-tab"],
        [".orca-tab", ".orca-tab-title"],
        ["#orca-files-head", "#orca-files-title"],
        [".orca-edit-head", ".orca-edit-path"],
        [".orca-edit-head", ".orca-edit-state"],
      ];
      const found: string[] = [];
      let checked = 0;
      for (const [box, text] of pairs) {
        for (const t of document.querySelectorAll(`${box} ${text}`)) {
          const b = t.closest(box)!.getBoundingClientRect();
          const r = t.getBoundingClientRect();
          checked++;
          if (r.height > 0 && (r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5)) found.push(`${text} in ${box}`);
        }
      }
      return { found, checked };
    });
    expect(outside.checked).toBeGreaterThanOrEqual(5);
    expect(outside.found).toEqual([]);
  });

  it("draws the text of the editor with the first font while none is chosen", async () => {
    await openFiles();
    await openA();
    expect(await browser.execute(() => getComputedStyle(document.querySelector(".orca-edit-body .cm-line")!).fontSize)).toBe("12.5px");
  });

  // A-21: the colors of the editor. The language is Rust's (`orca_file_read` answers `language`); the tokens are the elements that CodeMirror's highlighter gives its classes `tok-*`.
  const tokens = (kind: string) => textsOf(`.orca-edit-body .tok-${kind}`);
  const rust = (content: string) => text(content, "sig-1", "rust");

  it("colors the text of a file by its language, with the classes of the highlighter in the lines of the editor (A-21)", async () => {
    await openFiles();
    await openFileWith(rust('fn main() {\n    let x = "a"; // note\n}\n'));
    expect(await tokens("keyword")).toEqual(["fn", "let"]);
    expect(await tokens("string")).toEqual(['"a"']);
    expect(await tokens("comment")).toEqual(["// note"]);
    expect(await editorText()).toBe('fn main() {\n    let x = "a"; // note\n}\n');
    // The numbers are the editor's own box, apart from its text.
    await expect($(".orca-edit-body .cm-gutters")).toHaveAttribute("aria-hidden", "true");
  });

  it("reads xterm.js with the first terminal and CodeMirror with the first file, and highlight.js with no file: only a diff is colored by it, and none of them is read at the start (#414)", async () => {
    const read = (name: string) => browser.execute(`return typeof ${name} !== 'undefined'`);
    await openOrca(orcaOverview(sample(), worktrees()), { orca_terminal_read: ["$"], orca_files_list: root(), orca_files_ignored: rootIgnored, editor_settings: { autosaveMs: 100 } });
    expect(await read("TsunagiaiCodeMirror")).toBe(false);
    expect(await read("hljs")).toBe(false);
    await selectProject("example-app");
    await browser.waitUntil(() => read("Terminal"), { timeoutMsg: "xterm.js was never read" });
    expect(await read("TsunagiaiCodeMirror")).toBe(false);
    expect(await read("hljs")).toBe(false);
    await filesToggle().click();
    await openFileWith(rust("fn a() {}\n"));
    expect(await read("TsunagiaiCodeMirror")).toBe(true);
    expect(await read("hljs")).toBe(false);
    expect(await tokens("keyword")).toEqual(["fn"]);
  });

  it("shows the color of a token and the color of the plain text apart (A-21)", async () => {
    await openFiles();
    await openFileWith(rust("fn a() {}\n"));
    const colors = await browser.execute(() => ({
      keyword: getComputedStyle(document.querySelector(".orca-edit-body .tok-keyword")!).color,
      plain: getComputedStyle(document.querySelector(".orca-edit-body .cm-line")!).color,
    }));
    expect(colors.keyword).toBe("rgb(207, 34, 46)");
    expect(colors.plain).not.toBe(colors.keyword);
  });

  it("draws the text plain for a language the editor has no grammar for (A-21)", async () => {
    await openFiles();
    await openFileWith(text('const std = @import("std");\n', "sig-1", "zig"));
    expect(await count(".orca-edit-body [class*='tok-']")).toBe(0);
    expect(await editorText()).toBe('const std = @import("std");\n');
  });

  it("draws the text of the file as text, so a tag in it stays text (A-21)", async () => {
    await openFiles();
    await openFileWith(text('<img src=x onerror="alert(1)"> &amp;\n', "sig-1", "plaintext"));
    expect(await count(".orca-edit-body .cm-line img:not(.cm-widgetBuffer)")).toBe(0);
    expect(await editorText()).toBe('<img src=x onerror="alert(1)"> &amp;\n');
  });

  // A-26: a Markdown file (the language Rust names `markdown`) opens in the rich view that Milkdown draws, and has the buttons of the source (`<>`) and the rich view (the pencil) in its heading. `markdown_split` is Rust's cut of the front matter and `markdown_patch` puts the edit of the rich view into the text: the mocks answer them, and the spec checks what the page sends, draws and saves.
  type PatchCall = { original: string; before: string; after: string };
  // Types `t` at the end of the last paragraph of the rich view. The window of the E2E build has no focus, so a click does not focus the editor (and End does not move the caret): the script focuses it and puts the caret there, and the keys are real.
  async function typeRich(t: string) {
    await browser.execute(() => {
      const view = document.querySelector<HTMLElement>(".orca-edit-rich .ProseMirror")!;
      view.focus();
      const range = document.createRange();
      range.selectNodeContents(view.querySelector(":scope > p:last-child")!);
      range.collapse(false);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await browser.keys(t);
  }
  const mdSample = "# 見出し\n\n本文の **太字** と `code`\n\n- [x] 済み\n- [ ] 未\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";

  it("opens a Markdown file in the rich view, which Milkdown draws and which can be edited (A-26)", async () => {
    await openFiles();
    await openMarkdown(mdSample);
    expect(await rich("h1")).toEqual(["見出し"]);
    expect(await rich("strong")).toEqual(["太字"]);
    expect(await rich("p code")).toEqual(["code"]);
    expect(await rich("th")).toEqual(["a", "b"]);
    expect(await count('.orca-edit-rich li[data-item-type="task"]')).toBe(2);
    await expect($(".orca-edit-rich .ProseMirror")).toHaveAttribute("contenteditable", "true");
    await expect($(".orca-edit-rich")).toBeDisplayed();
    await expect($(".orca-edit-body")).not.toBeDisplayed();
    await expect(modeButton("リッチ")).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "false");
    await expect(modeButton("プレビュー")).not.toBeDisplayed();
    await expect(modeButton("再読み込み")).not.toBeDisplayed();
    expect(await callsOf("markdown_split")).toEqual([{ text: mdSample }]);
    // The unchanged export is what Rust is asked to put into the text, to know that it can.
    const [check] = (await callsOf("markdown_patch")) as PatchCall[];
    expect(check.original).toBe(mdSample);
    expect(check.before).toContain("見出し");
    expect(check.after).toBe(check.before);
  });

  it("reads Milkdown from vendor/ when the first Markdown file is drawn, and not at the start (A-26)", async () => {
    const read = () => browser.execute("return typeof TsunagiaiMilkdown !== 'undefined'");
    await openFiles();
    expect(await read()).toBe(false);
    await openMarkdown("# a\n");
    expect(await read()).toBe(true);
  });

  it("gives Milkdown the body without the front matter, which Rust cuts off (A-26)", async () => {
    const content = "---\ntitle: 題\n---\n# 本文\n";
    await openFiles();
    await openMarkdown(content, "# 本文\n", "---\ntitle: 題\n---\n");
    expect(await callsOf("markdown_split")).toEqual([{ text: content }]);
    expect(await rich("h1")).toEqual(["本文"]);
    expect(await browser.execute(() => document.querySelector(".orca-edit-rich")!.textContent)).not.toContain("title");
  });

  // A-26: a code block of the language `mermaid` is drawn as the diagram that Pele makes, in its place; the document is the same, so what is saved is the same.
  const fence = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``;
  const flow = "flowchart LR\n  A[開始] --> B[終了]";
  const diagramBox = ".orca-edit-rich pre[data-diagram='drawn']";
  const diagramText = () => browser.execute((s) => document.querySelector(`${s} svg`)?.textContent ?? null, diagramBox);

  it("draws a mermaid block as a diagram in place of its code, reads Pele only for such a file, and sends the same text to markdown_patch (A-26)", async () => {
    const content = `# 図\n\n${fence(flow)}\n\n末尾\n`;
    await openFiles();
    expect(await browser.execute("return typeof pele")).toBe("undefined");
    await openMarkdown(content);
    await $(diagramBox).waitForExist({ timeoutMsg: "the diagram was never drawn" });
    expect(await count(`${diagramBox} svg.pele`)).toBe(1);
    expect(await diagramText()).toContain("開始");
    expect(await count(".orca-edit-rich .orca-diagram svg")).toBe(1);
    expect(await browser.execute(() => document.querySelectorAll('script[src$="pele.global.js"]').length)).toBe(1);
    // The code is not shown: the block is the diagram alone.
    await expect($(`${diagramBox} > code`)).not.toBeDisplayed();
    expect(await browser.execute(() => (document.querySelector(".orca-edit-rich") as HTMLElement).innerText)).not.toContain("flowchart");
    // The document is the text of the file: the export and the patch are what they are without a diagram.
    const calls = (await callsOf("markdown_patch")) as PatchCall[];
    const check = calls[calls.length - 1];
    expect(check.original).toBe(content);
    expect(check.before).toContain(fence(flow));
    expect(check.after).toBe(check.before);
    // Typing elsewhere in the view sends the diagram's text as it was.
    await mock("markdown_patch", patched(`${content}X`));
    await typeRich("X");
    const [call] = (await waitForCalls("markdown_patch")) as PatchCall[];
    expect(call.before).toBe(check.before);
    expect(call.after).toContain(fence(flow));
    expect(call.after).toContain("末尾X");
    // The source is the text, with the diagram's text to edit.
    await modeButton("ソース").click();
    await waitForText(`${content}X`);
  });

  it("does not read Pele for a Markdown file with no mermaid block (A-26)", async () => {
    await openFiles();
    await openMarkdown(mdSample);
    expect(await rich("h1")).toEqual(["見出し"]);
    expect(await browser.execute("return typeof pele")).toBe("undefined");
    expect(await browser.execute(() => document.querySelectorAll('script[src$="pele.global.js"]').length)).toBe(0);
  });

  it("leaves a mermaid block that Pele cannot draw as a code block with its text (A-26)", async () => {
    const bad = "flowchart TD\n  A[開始 --> ((";
    await openFiles();
    await openMarkdown(`# 図\n\n${fence(bad)}\n`);
    await browser.waitUntil(() => browser.execute("return typeof pele !== 'undefined'"), { timeoutMsg: "Pele was never read" });
    await settle();
    expect(await count(".orca-edit-rich pre[data-diagram]")).toBe(0);
    expect(await count(".orca-edit-rich .orca-diagram svg")).toBe(0);
    await expect($(".orca-edit-rich pre > code")).toBeDisplayed();
    expect(await rich("pre > code")).toEqual([bad]);
    const [check] = (await callsOf("markdown_patch")) as PatchCall[];
    expect(check.before).toContain(fence(bad));
  });

  // The caret at the start (`start`) or the end of the first element `selector` of the rich view, which gets the focus; the window of the E2E build has no focus, so the script puts it there and the keys are real.
  const caretIn = (selector: string, start: boolean) =>
    browser.execute(
      (s, atStart) => {
        const view = document.querySelector<HTMLElement>(".orca-edit-rich .ProseMirror")!;
        view.focus();
        const range = document.createRange();
        range.selectNodeContents(view.querySelector(s)!);
        range.collapse(atStart);
        const selection = getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
      },
      selector,
      start,
    );

  it("keeps a mermaid block typed in the rich view as code that can be edited, also when its text could be drawn (A-26)", async () => {
    await openFiles();
    await openMarkdown(`# 図\n\n${fence("")}\n\n末尾\n`);
    await browser.waitUntil(() => browser.execute("return typeof pele !== 'undefined'"), { timeoutMsg: "Pele was never read" });
    expect(await count(".orca-edit-rich pre[data-diagram]")).toBe(0);
    await caretIn("pre > code", false);
    await browser.keys("graph");
    await browser.keys(" TD");
    // The text is a diagram that Pele draws, and the block is still the code that is being typed.
    await browser.waitUntil(async () => (await rich("pre > code")).join("") === "graph TD", { timeoutMsg: "the typing never reached the block" });
    expect(await count(".orca-edit-rich pre[data-diagram]")).toBe(0);
    expect(await count(".orca-edit-rich .orca-diagram")).toBe(0);
    await expect($(".orca-edit-rich pre > code")).toBeDisplayed();
    expect(await browser.execute(() => document.querySelector(".orca-edit-rich pre")!.hasAttribute("contenteditable"))).toBe(false);
    // What the editor exports is the typed text (the patch is sent after the wait for more changes).
    await browser.waitUntil(async () => ((await callsOf("markdown_patch")) as PatchCall[]).some((c) => c.after.includes(fence("graph TD"))), { timeoutMsg: "the typed block never reached markdown_patch" });
  });

  it("turns a drawn diagram into code that holds the text of the paragraph that Backspace joined to it (A-26)", async () => {
    await openFiles();
    await openMarkdown(`# 図\n\n${fence(flow)}\n\n末尾\n`);
    await $(diagramBox).waitForExist({ timeoutMsg: "the diagram was never drawn" });
    await caretIn(":scope > p:last-child", true);
    await browser.keys("Backspace");
    await browser.waitUntil(async () => (await count(".orca-edit-rich pre[data-diagram]")) === 0, { timeoutMsg: "the diagram never went" });
    expect(await count(".orca-edit-rich .orca-diagram")).toBe(0);
    await expect($(".orca-edit-rich pre > code")).toBeDisplayed();
    expect((await rich("pre > code"))[0]).toContain("末尾");
    expect((await rich("pre > code"))[0]).toContain("flowchart LR");
  });

  it("draws the diagram again when the rich view is drawn again by the clock, and keeps the scroll (A-18, A-26)", async () => {
    const first = `# 図\n\n${fence(flow)}\n${"\n行\n".repeat(60)}`;
    const next = `# 図\n\n${fence("flowchart LR\n  A[再読] --> B[完了]")}\n${"\n行\n".repeat(60)}`;
    await openFiles({ ...timers({ orcaClock: 1000 }), editor_settings: { autosaveMs: 60000 } });
    await openMarkdown(first);
    await $(diagramBox).waitForExist({ timeoutMsg: "the diagram was never drawn" });
    expect(await diagramText()).toContain("開始");
    await browser.execute(() => {
      document.querySelector(".orca-edit-rich")!.scrollTop = 300;
    });
    await mocks({ markdown_split: parts(next), markdown_patch: patched(next), orca_file_read: text(next, "sig-2", "markdown") });
    await browser.waitUntil(async () => ((await diagramText()) ?? "").includes("再読"), { timeoutMsg: "the diagram was never drawn again" });
    expect(await diagramText()).not.toContain("開始");
    expect(await count(".orca-edit-rich .orca-diagram svg")).toBe(1);
    expect(await browser.execute(() => document.querySelector(".orca-edit-rich")!.scrollTop)).toBe(300);
  });

  // A-26: the band under the paragraph of the caret (`.orca-edit-rich-band`).
  const richBand = () =>
    browser.execute(() => {
      const b = document.querySelector<HTMLElement>(".orca-edit-rich-band")!;
      const r = b.getBoundingClientRect();
      return { hidden: b.hidden, top: r.top, bottom: r.bottom, left: r.left, right: r.right, background: getComputedStyle(b).backgroundColor };
    });
  const boxOf = (selector: string) =>
    browser.execute((s) => {
      const r = document.querySelector(`.orca-edit-rich .ProseMirror ${s}`)!.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left };
    }, selector);
  // The caret at the start of the first element `selector` of the rich view, which has the focus (or, with `whole`, the whole content of the element selected).
  const caretInRich = (selector: string, whole = false) =>
    browser.execute(
      (s, all) => {
        const view = document.querySelector<HTMLElement>(".orca-edit-rich .ProseMirror")!;
        view.focus();
        const r = document.createRange();
        r.selectNodeContents(view.querySelector(s)!);
        if (!all) r.collapse(true);
        const selection = getSelection()!;
        selection.removeAllRanges();
        selection.addRange(r);
      },
      selector,
      whole,
    );
  const bandAt = (selector: string) =>
    browser.waitUntil(
      async () => {
        const [b, box] = [await richBand(), await boxOf(selector)];
        return !b.hidden && Math.abs(b.top - box.top) < 1 && Math.abs(b.bottom - box.bottom) < 1;
      },
      { timeoutMsg: `the band never came under ${selector}` },
    );
  const richBandHidden = () => browser.waitUntil(async () => (await richBand()).hidden, { timeoutMsg: "the band of the rich view never went" });

  it("lays a faint band under the paragraph of the caret in the rich view, the heading and the item of a list included, and not over a selected range (A-26)", async () => {
    await openFiles();
    await openMarkdown(mdSample);
    await caretInRich("h1");
    await bandAt("h1");
    expect((await richBand()).background).not.toBe("rgba(0, 0, 0, 0)");
    await caretInRich("p");
    await bandAt("p");
    await caretInRich("li p");
    await bandAt("li p");
    // The band is as wide as the editor, so it reaches the marks of the list on the left of the item.
    expect((await richBand()).left).toBeLessThan((await boxOf("li p")).left);
    await caretInRich("p", true);
    await richBandHidden();
    await caretInRich("p");
    await bandAt("p");
    await browser.execute(() => document.querySelector<HTMLElement>(".orca-edit-rich .ProseMirror")!.blur());
    await richBandHidden();
  });

  it("switches a Markdown file to its source and back to the rich view with the buttons (A-26)", async () => {
    await openFiles();
    await openMarkdown("# 見出し\n");
    await modeButton("ソース").click();
    await expect($(".orca-edit-body")).toBeDisplayed();
    await expect($(".orca-edit-rich")).not.toBeDisplayed();
    await waitForText("# 見出し\n");
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton("リッチ")).toHaveAttribute("aria-pressed", "false");
    expect(await count(".orca-edit-rich .ProseMirror")).toBe(0);
    // The typing in the source is what the rich view draws next.
    await mock("orca_file_write", saved("sig-2"));
    await type("追記\n");
    await modeButton("リッチ").click();
    await waitForCount(".orca-edit-rich .ProseMirror", 1);
    await expect($(".orca-edit-rich")).toBeDisplayed();
    await expect($(".orca-edit-body")).not.toBeDisplayed();
    expect(await callsOf("markdown_split")).toEqual([{ text: "# 見出し\n" }, { text: "# 見出し\n追記\n" }]);
  });

  it("keeps the view of a Markdown file while it is open, when another tab is shown and the file again (A-26)", async () => {
    await openFiles();
    await openMarkdown("# 見出し\n");
    await modeButton("ソース").click();
    await tabOf(claude).$(".orca-tab-btn").click();
    await tabOf("file:1").$(".orca-tab-btn").click();
    await expect($(CONTENT)).toBeDisplayed();
    await expect($(".orca-edit-rich")).not.toBeDisplayed();
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "true");
  });

  const front = "---\ntitle: 題\n---\n";
  const body = "# 見出し\n\n* 項目\n\n本文\n";
  const edited = `${front}# 見出し\n\n* 項目\n\n本文X\n`;

  it("puts what is typed in the rich view into the original text through markdown_patch, and saves that text (A-26)", async () => {
    const content = front + body;
    await openFiles();
    await openMarkdown(content, body, front);
    const [check] = (await callsOf("markdown_patch")) as PatchCall[];
    await mock("markdown_patch", patched(edited));
    const write = await mock("orca_file_write", saved("sig-2"));
    await typeRich("X");
    const [call] = (await waitForCalls("markdown_patch")) as PatchCall[];
    // The whole file with its front matter and its own notation is the original; the editor's exports are the before and after of its body.
    expect(call.original).toBe(content);
    expect(call.before).toBe(check.before);
    expect(call.after).toContain("本文X");
    expect(call.after).not.toContain("title");
    // What is saved is Rust's answer, not the export of the editor.
    expect(await waitForCalls(write)).toEqual([{ path: "/work/example-app", relative: "a.rs", content: edited, crlf: false, signature: "sig-1", environment: null }]);
    await expect(stateText()).toHaveText("保存しました");
    await waitForText(edited);
  });

  it("shows the states of the save for an edit of the rich view as for typing in the source (A-26)", async () => {
    await openFiles({ editor_settings: { autosaveMs: 500 } });
    await openMarkdown(body);
    await mock("markdown_patch", patched(`${body}X`));
    const write = await mock("orca_file_write", holds);
    await typeRich("X");
    await expect(stateText()).toHaveText("保存待ち");
    expect(await dirtyMarks()).toBe(1);
    await waitForCalls(write);
    await expect(stateText()).toHaveText("保存中");
    await release(write, saved("sig-2"));
    await expect(stateText()).toHaveText("保存しました");
    await browser.waitUntil(async () => (await dirtyMarks()) === 0, { timeoutMsg: "the mark of the tab stayed" });
  });

  it("carries an edit of the rich view to the source at once, and the typing of the source back to the rich view (A-26)", async () => {
    const content = front + body;
    await openFiles();
    await openMarkdown(content, body, front);
    await mock("markdown_patch", patched(edited));
    await mock("orca_file_write", saved("sig-2"));
    await typeRich("X");
    // Pressed before the wait for more changes has passed: the edit is in the editor when the source is shown.
    await modeButton("ソース").click();
    await waitForText(edited);
    await expect($(".orca-edit-rich")).not.toBeDisplayed();
    await type("Y");
    await modeButton("リッチ").click();
    await waitForCount(".orca-edit-rich .ProseMirror", 1);
    expect(await callsOf("markdown_split")).toEqual([{ text: content }, { text: `${edited}Y` }]);
  });

  it("opens a file that Rust cannot put an edit into in the source, and shows its rich view read only (A-26)", async () => {
    await openFiles();
    await startMarkdown(body, body, "", { kind: "conflict" });
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "true");
    await expect($(CONTENT)).toBeDisplayed();
    await waitForText(body);
    await modeButton("リッチ").click();
    await waitForCount(".orca-edit-rich .ProseMirror", 1);
    await waitForCalls("markdown_patch", 2);
    await settle();
    await expect($(".orca-edit-rich .ProseMirror")).toHaveAttribute("contenteditable", "false");
    await expect(modeButton("リッチ")).toHaveAttribute("aria-pressed", "true");
  });

  it("switches to the source and saves nothing when Rust cannot put an edit into the text (A-26)", async () => {
    await openFiles();
    await openMarkdown(body);
    await mock("markdown_patch", { kind: "conflict" } satisfies MarkdownPatchResult);
    const write = await mock("orca_file_write", saved("sig-2"));
    await typeRich("X");
    await expect(modeButton("ソース")).toHaveAttribute("aria-pressed", "true");
    await waitForText(body);
    // The autosave wait of `openFiles` is 100 ms.
    await browser.pause(300);
    expect(await callsOf(write)).toEqual([]);
  });

  it("shows no buttons for a file that is not Markdown, and its text stays in the editor (A-26)", async () => {
    await openFiles();
    await openFileWith(rust("fn main() {}\n"));
    await expect($(".orca-edit-modes")).not.toBeDisplayed();
    await expect($(".orca-edit-rich")).not.toBeDisplayed();
    await expect($(CONTENT)).toBeDisplayed();
    expect(await callsOf("markdown_split")).toEqual([]);
  });

  it("colors the text again at each key (A-21)", async () => {
    await openFiles();
    await openFileWith(rust("let a = 1;\n"));
    expect(await tokens("comment")).toEqual([]);
    await type("// typed");
    await browser.waitUntil(async () => (await tokens("comment")).length === 1, { timeoutMsg: "the typed line was never colored" });
    expect(await tokens("comment")).toEqual(["// typed"]);
    expect(await editorText()).toBe("let a = 1;\n// typed");
  });

  it("draws only the lines near the window, and colors them, for a long text (A-21)", async () => {
    await openFiles();
    await openFileWith(rust("let a = 1;\n".repeat(3000)));
    await browser.waitUntil(async () => (await count(".orca-edit-body .tok-keyword")) > 0, { timeoutMsg: "the long text was never colored" });
    expect(await count(".orca-edit-body .cm-line")).toBeLessThan(3000);
  });

  // A-18: the band under the line of the caret (`.cm-activeLine`, which the editor marks only while it has the focus and nothing is selected), and where it is on the page.
  const band = () =>
    browser.execute(() => {
      const content = document.querySelector(".orca-edit-body .cm-content")!;
      const lines = [...content.querySelectorAll(".cm-line")];
      const at = lines.findIndex((l) => l.classList.contains("cm-activeLine"));
      if (at === -1) return { shown: false, line: null, top: 0, bottom: 0, width: 0, textWidth: 0, background: "", count: 0 };
      const r = lines[at].getBoundingClientRect();
      return { shown: true, line: String(at), top: r.top, bottom: r.bottom, width: r.width, textWidth: content.getBoundingClientRect().width, background: getComputedStyle(lines[at]).backgroundColor, count: lines.filter((l) => l.classList.contains("cm-activeLine")).length };
    });
  // The box of the letter at `index` of the text.
  const glyph = async (index: number) => {
    const [box] = await charBoxes(index);
    return { top: box!.top, bottom: box!.bottom };
  };
  // Gives the editor the focus and puts the selection `start` to `end` in it: the caret is moved by the script (the window of the E2E build has no focus, so a click does not focus the editor).
  const caretAt = setCaret;
  // `setCaret` dispatches `selectionchange` in the same task, but an initial measurement right after opening a file can still redraw the lines: retry until `.cm-activeLine` settles on the target line.
  const bandOn = (line: string, start: number) =>
    browser.waitUntil(
      async () => {
        await caretAt(start);
        return (await band()).line === line;
      },
      { timeoutMsg: `the band never came to line ${line}` },
    );
  const bandHiddenOver = (start: number, end: number) =>
    browser.waitUntil(
      async () => {
        await caretAt(start, end);
        return !(await band()).shown;
      },
      { timeoutMsg: "the band never went over a selected range" },
    );
  // The blur is an event of the editor and is not put back by a draw: it is waited for as it is.
  const bandHidden = () => browser.waitUntil(async () => !(await band()).shown, { timeoutMsg: "the band never went" });

  it("lays a faint band under the line of the caret, across the box of the text and under the letters, and moves it with the caret (A-18)", async () => {
    await openFiles();
    await openA("alpha\nbeta\ngamma\n");
    await bandOn("0", 0);
    await bandOn("1", 6);
    const b = await band();
    const letter = await glyph(6);
    const next = await glyph(11);
    expect(b.count).toBe(1);
    expect(b.top).toBeLessThanOrEqual(letter.top);
    expect(b.bottom).toBeGreaterThanOrEqual(letter.bottom);
    expect(b.bottom).toBeLessThanOrEqual(next.top);
    expect(b.width).toBeCloseTo(b.textWidth, 0);
    expect(b.background).toBe("rgba(90, 107, 98, 0.1)");
    await bandOn("2", 11);
    expect((await band()).top).toBeGreaterThan(b.top);
    await bandOn("1", 6);
    expect((await band()).top).toBe(b.top);
  });

  it("does not draw the band over a selected range, and takes it off when the editor loses the focus (A-18)", async () => {
    await openFiles();
    await openA("alpha\nbeta\ngamma\n");
    await bandOn("1", 6);
    await bandHiddenOver(6, 7);
    await bandOn("1", 6);
    await blurEditor();
    await bandHidden();
  });

  it("keeps the band on its line while the text scrolls (A-18)", async () => {
    await openFiles();
    await openA("x\n".repeat(200));
    // The editor puts the numbers on the lines when it has measured the text, a frame after the text is drawn: the number of a line is at that line once it has measured (`line` is the index of the line in the page).
    const numberAtLine = (n: string, line: number) =>
      browser.execute(
        (text, at) => {
          const lines = document.querySelectorAll(".orca-edit-body .cm-content .cm-line");
          const number = [...document.querySelectorAll<HTMLElement>(".orca-edit-body .cm-lineNumbers .cm-gutterElement")].find((e) => e.style.visibility !== "hidden" && e.textContent === text);
          return number !== undefined && lines[at] !== undefined && Math.abs(number.getBoundingClientRect().top - lines[at].getBoundingClientRect().top) < 0.5;
        },
        n,
        line,
      );
    await browser.waitUntil(() => numberAtLine("1", 0), { timeoutMsg: "the first number never came to the first line" });
    // `setCaret` dispatches `selectionchange` in the same task; retry until the editor's initial layout settles and `.cm-activeLine` is on line 3.
    await browser.waitUntil(
      async () => {
        await caretAt(6);
        return (await band()).line === "3";
      },
      { timeoutMsg: "the band never came to line 3" },
    );
    await browser.waitUntil(() => numberAtLine("4", 3), { timeoutMsg: "the number of the band's line never came to it" });
    const before = (await band()).top;
    await browser.execute(() => {
      document.querySelector(".orca-edit-body .cm-scroller")!.scrollTop = 48;
    });
    await browser.waitUntil(async () => Math.abs((await band()).top - (before - 48)) < 0.5, { timeoutMsg: "the band never followed the scroll" });
  });

  // A-18: the numbers of the lines, in the editor's own box at the left of the text (`.cm-gutters`): the numbers of the lines near the window, and the widest one in a hidden element that sets the width.
  const numbers = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-edit-body .cm-lineNumbers .cm-gutterElement")].filter((e) => e.style.visibility !== "hidden").map((e) => e.textContent));
  // The number of the last line drawn (the first element is the hidden one that sets the width, with the digits of the last number as nines).
  const lastNumber = () =>
    browser.execute(() => {
      const drawn = [...document.querySelectorAll<HTMLElement>(".orca-edit-body .cm-lineNumbers .cm-gutterElement")].filter((e) => e.style.visibility !== "hidden");
      return drawn[drawn.length - 1].textContent;
    });
  // Scrolls the text to its end until the number `last` is the last one drawn (the heights of the lines not drawn are estimated, so the end moves while they are drawn).
  const scrollTo = (last: string) =>
    browser.waitUntil(
      async () => {
        await browser.execute(() => {
          const scroller = document.querySelector(".orca-edit-body .cm-scroller")!;
          scroller.scrollTop = scroller.scrollHeight;
        });
        return (await lastNumber()) === last;
      },
      { timeoutMsg: `the numbers never came to ${last}` },
    );
  const countTo = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));
  const gutterWidth = () => browser.execute(() => document.querySelector(".orca-edit-body .cm-gutters")!.getBoundingClientRect().width);

  it("numbers the lines of the text from 1, one number for each line, in the font of the text and in a fainter color (A-18)", async () => {
    await openFiles();
    await openA("fn main() {\n    run();\n}\n");
    // The empty line after the last line break is a line of the editor, and has its number.
    expect(await numbers()).toEqual(["1", "2", "3", "4"]);
    const look = await browser.execute(() => {
      const g = getComputedStyle(document.querySelector(".orca-edit-body .cm-gutters")!);
      const n = getComputedStyle([...document.querySelectorAll<HTMLElement>(".orca-edit-body .cm-lineNumbers .cm-gutterElement")].find((e) => e.style.visibility !== "hidden")!);
      const a = getComputedStyle(document.querySelector(".orca-edit-body .cm-line")!);
      return { gutter: [n.fontFamily, n.fontSize, n.lineHeight, g.color, n.textAlign], line: [a.fontFamily, a.fontSize, a.lineHeight, a.color] };
    });
    expect(look.gutter.slice(0, 3)).toEqual(look.line.slice(0, 3));
    expect(look.gutter[4]).toBe("right");
    expect(look.gutter[3]).not.toBe(look.line[3]);
    expect(look.gutter[3]).toBe("rgb(90, 107, 98)");
  });

  it("numbers the lines with the family and size chosen for the editor (A-18, A-20)", async () => {
    await openFiles({ font_settings: fontSettings({ editor: { family: "Menlo", size: 18 }, orcaWork: { family: null, size: 13 } }) });
    await openA("a\nb\n");
    await browser.waitUntil(async () => (await browser.execute(() => getComputedStyle(document.querySelector(".orca-edit-body .cm-gutters")!).fontSize)) === "18px", { timeoutMsg: "the numbers never took the size" });
    const font = await browser.execute(() => ({ gutter: getComputedStyle(document.querySelector(".orca-edit-body .cm-gutters")!).fontFamily, line: getComputedStyle(document.querySelector(".orca-edit-body .cm-line")!).fontFamily }));
    expect(font.gutter).toContain("Menlo");
    expect(font.gutter).toBe(font.line);
  });

  it("keeps the numbers in step with the lines as they are typed and deleted, and widens the box with the digits (A-18)", async () => {
    await openFiles();
    await openA("1\n2\n3\n4\n5\n6\n7\n8\n");
    expect(await numbers()).toEqual(countTo(9));
    const narrow = await gutterWidth();
    await type("9\n");
    await browser.waitUntil(async () => (await numbers()).length === 10, { timeoutMsg: "the numbers never grew" });
    expect(await numbers()).toEqual(countTo(10));
    expect(await gutterWidth()).toBeGreaterThan(narrow);
    await setText("1\n2\n3\n");
    await browser.waitUntil(async () => (await numbers()).length === 4, { timeoutMsg: "the numbers never shrank" });
    expect(await numbers()).toEqual(countTo(4));
    expect(await gutterWidth()).toBe(narrow);
    // Typing inside a line changes no number.
    await setText("1\n2x\n3\n");
    expect(await numbers()).toEqual(countTo(4));
    // An empty text is one line.
    await setText("");
    await browser.waitUntil(async () => (await numbers()).length === 1, { timeoutMsg: "the numbers never came back to one" });
    expect(await numbers()).toEqual(["1"]);
  });

  it("numbers a long text, and one line more at a key (A-18)", async () => {
    await openFiles();
    await openA("x\n".repeat(5000));
    expect((await numbers()).slice(0, 3)).toEqual(["1", "2", "3"]);
    await scrollTo("5001");
    await type("y\n");
    await browser.waitUntil(async () => (await lastNumber()) === "5002", { timeoutMsg: "the numbers never grew" });
  });

  it("keeps the numbers at the left while the text scrolls sideways, and moves them with the vertical scroll (A-18)", async () => {
    await openFiles();
    await openA(`${"x".repeat(400)}\n`.repeat(200));
    const first = () =>
      browser.execute(() => {
        const one = [...document.querySelectorAll<HTMLElement>(".orca-edit-body .cm-lineNumbers .cm-gutterElement")].find((e) => e.style.visibility !== "hidden")!;
        return {
          left: document.querySelector(".orca-edit-body .cm-gutters")!.getBoundingClientRect().left,
          numberLeft: one.getBoundingClientRect().left,
          numberTop: one.getBoundingClientRect().top,
          lineTop: document.querySelector(".orca-edit-body .cm-line")!.getBoundingClientRect().top,
          text: one.textContent,
        };
      });
    // The editor puts the numbers on the lines when it has measured the text, a frame after the text is drawn.
    await browser.waitUntil(async () => {
      const at = await first();
      return Math.abs(at.numberTop - at.lineTop) < 0.5;
    }, { timeoutMsg: "the first number never came to the first line" });
    const before = await first();
    await browser.execute(() => {
      const scroller = document.querySelector(".orca-edit-body .cm-scroller")!;
      scroller.scrollTop = 48;
      scroller.scrollLeft = 60;
    });
    await browser.waitUntil(async () => Math.abs((await first()).numberTop - (before.numberTop - 48)) < 0.5, { timeoutMsg: "the numbers never followed the scroll" });
    const moved = await first();
    expect(moved.left).toBe(before.left);
    expect(moved.numberLeft).toBe(before.numberLeft);
    expect(moved.numberTop).toBeCloseTo(moved.lineTop, 0);
    // The first number of the lines in view is that of the line the text shows there.
    expect(moved.text).toBe("1");
  });

  it("keeps the numbers out of the selection, the copy and the reading aloud, and out of the text (A-18)", async () => {
    await openFiles();
    await openA("alpha\nbeta\n");
    const gutter = await browser.execute(() => {
      const g = document.querySelector<HTMLElement>(".orca-edit-body .cm-gutters")!;
      return { hidden: g.getAttribute("aria-hidden"), userSelect: getComputedStyle(g).getPropertyValue("-webkit-user-select"), inContent: document.querySelector(".orca-edit-body .cm-content")!.contains(g) };
    });
    expect(gutter.hidden).toBe("true");
    expect(gutter.userSelect).toBe("none");
    expect(gutter.inContent).toBe(false);
    // What a copy of the text takes is the text and nothing of the numbers.
    expect(await editorText()).toBe("alpha\nbeta\n");
  });

  // A-18: folding. The arrows are the elements `.orca-fold` of the lines that can fold, in the gutter right of the numbers; the lines drawn and the `…` are read from the page.
  const json = '{\n  "a": {\n    "b": 1\n  },\n  "c": 2\n}\n';
  const ruby = "class A\n  def b\n    1\n  end\nend\n";
  const lineTexts = () => browser.execute(() => [...document.querySelectorAll(".orca-edit-body .cm-line")].map((l) => l.textContent));
  // The n-th arrow (from 1) of the lines that can fold; the first element of the gutter is the hidden one that sets its width.
  const arrow = (n: number) => $(`(//div[contains(@class,"cm-foldGutter")]//div[contains(@class,"cm-gutterElement")][not(contains(@style,"hidden"))]//span[contains(@class,"orca-fold")])[${n}]`);
  const arrows = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>(".orca-edit-body .cm-foldGutter .cm-gutterElement")]
        .filter((e) => e.style.visibility !== "hidden" && e.querySelector(".orca-fold") !== null)
        .map((e) => {
          const mark = e.querySelector<HTMLElement>(".orca-fold")!;
          return { open: mark.classList.contains("open"), visibility: getComputedStyle(mark).visibility, title: mark.title, sameRow: e.getBoundingClientRect().top >= document.querySelector(".orca-edit-body .cm-lineNumbers")!.getBoundingClientRect().top };
        }),
    );
  const waitForArrows = (n: number) => browser.waitUntil(async () => (await arrows()).length === n, { timeoutMsg: `there were never ${n} arrows of folding` });
  // The pointer over the gutter, and away from it (over the heading of the editor).
  const overGutter = () => browser.action("pointer").move({ origin: $(".orca-edit-body .cm-foldGutter") }).perform();
  const awayFromGutter = () => browser.action("pointer").move({ origin: $(".orca-edit-head") }).perform();
  const pressOn = async (target: ChainablePromiseElement) => {
    await overGutter();
    await browser.action("pointer").move({ origin: target }).down().up().perform();
  };
  const placeholders = () => browser.execute(() => [...document.querySelectorAll(".orca-edit-body .cm-foldPlaceholder")].map((p) => ({ text: p.textContent, title: p.getAttribute("title") })));
  const openJson = async () => {
    await openFiles();
    await openFileWith(text(json, "sig-1", "json"));
    await waitForArrows(2);
  };

  it("draws the arrow of a line of JSON that can fold right of the numbers, only while the pointer is over them, and folds the lines with a press (A-18)", async () => {
    await openJson();
    await awayFromGutter();
    expect(await arrows()).toEqual([
      { open: true, visibility: "hidden", title: "", sameRow: true },
      { open: true, visibility: "hidden", title: "", sameRow: true },
    ]);
    // It is at the right of the numbers.
    expect(await browser.execute(() => document.querySelector(".orca-edit-body .cm-foldGutter")!.getBoundingClientRect().left >= document.querySelector(".orca-edit-body .cm-lineNumbers")!.getBoundingClientRect().right - 0.5)).toBe(true);
    // :hover never matches in the E2E window (it is hidden): the rule that shows an open line's arrow is read from the stylesheet, and it is the pointer over the numbers.
    const showing = await browser.execute(() => {
      for (const sheet of document.styleSheets)
        for (const rule of sheet.cssRules) if (rule instanceof CSSStyleRule && rule.selectorText.includes(".orca-fold.open") && rule.style.visibility === "visible") return rule.selectorText;
      return null;
    });
    expect(showing).toContain(".cm-gutters:hover");
    await pressOn(arrow(2));
    await browser.waitUntil(async () => (await placeholders()).length === 1, { timeoutMsg: "the line never folded" });
    expect(await lineTexts()).toEqual(["{", '  "a": {…},', '  "c": 2', "}", ""]);
    expect(await placeholders()).toEqual([{ text: "…", title: null }]);
    // A folded line keeps its arrow (right) without the pointer over the numbers.
    await awayFromGutter();
    expect((await arrows()).map((a) => [a.open, a.visibility])).toEqual([[true, "hidden"], [false, "visible"]]);
    await waitForText(json);
  });

  it("opens a fold with a press on the `…` or on the arrow of the folded line (A-18)", async () => {
    await openJson();
    await pressOn(arrow(2));
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 1);
    await browser.action("pointer").move({ origin: $(".orca-edit-body .cm-foldPlaceholder") }).down().up().perform();
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 0);
    expect(await lineTexts()).toEqual(["{", '  "a": {', '    "b": 1', "  },", '  "c": 2', "}", ""]);
    await pressOn(arrow(2));
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 1);
    await pressOn(arrow(2));
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 0);
    expect(await lineTexts()).toHaveLength(7);
  });

  it("folds a Ruby file by the indentation, and keeps the line of its end (A-18)", async () => {
    await openFiles();
    await openFileWith(text(ruby, "sig-1", "ruby"));
    await waitForArrows(2);
    await pressOn(arrow(2));
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 1);
    expect(await lineTexts()).toEqual(["class A", "  def b…", "  end", "end", ""]);
    await pressOn(arrow(1));
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 1);
    // The outer fold takes the inner one with the lines, and its last line, the `end` of the class, stays.
    expect(await lineTexts()).toEqual(["class A…", "end", ""]);
  });

  it("folds the range at the caret with Option and Command with [ and opens it with ] (A-18)", async () => {
    await openJson();
    // `setCaret` dispatches `selectionchange` in the same task; retry until the editor's initial layout settles and `.cm-activeLine` is on line 1 before pressing the key.
    await browser.waitUntil(
      async () => {
        await setCaret(5);
        return (await band()).line === "1";
      },
      { timeoutMsg: "the band never came to line 1" },
    );
    await pressFold();
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 1);
    expect(await lineTexts()).toEqual(["{", '  "a": {…},', '  "c": 2', "}", ""]);
    await pressUnfold();
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 0);
    expect(await lineTexts()).toHaveLength(7);
  });

  it("saves the whole text of a file with a range folded, and a fold alone saves nothing (A-18)", async () => {
    await openJson();
    const write = await mock("orca_file_write", saved("sig-2"));
    await pressOn(arrow(2));
    await waitForCount(".orca-edit-body .cm-foldPlaceholder", 1);
    await browser.pause(500);
    expect(await callsOf(write)).toEqual([]);
    expect(await editorText()).toBe(json);
    await typeIn("x");
    const [call] = (await waitForCalls(write)) as { content: string }[];
    expect(call.content).toBe(`${json}x`);
  });

  it("indents the line with Tab, and carries the indent of the line to the next one with Enter (A-18)", async () => {
    await openFiles();
    await openA("a\n");
    await setCaret(0);
    await pressTab();
    await waitForText("  a\n");
    // The caret is at the end of "  a": Enter opens a line with the same indent.
    await setCaret(3);
    await pressEnter();
    await waitForText("  a\n  \n");
  });

  it("says why the file is not shown when CodeMirror cannot be read, and shows it when the file is opened again (A-18)", async () => {
    await openFiles();
    await mock("orca_file_read", text("fn main() {}\n"));
    await waitForCount("#orca-files-tree .orca-file", 4);
    // The read of the script fails, as a script that is gone does.
    await browser.execute(() => {
      const original = document.head.append.bind(document.head);
      document.head.append = (...nodes: (Node | string)[]) => {
        const mine = (n: Node | string) => n instanceof HTMLScriptElement && n.src.endsWith("/vendor/codemirror.js");
        for (const n of nodes) if (mine(n)) setTimeout(() => (n as HTMLScriptElement).onerror?.(new Event("error")), 0);
        original(...nodes.filter((n) => !mine(n)));
      };
    });
    await doublePress("a.rs");
    await waitForCard("vendor/codemirror.js を読めませんでした");
    expect(await count(CARDS)).toBe(1);
    await expect($(CONTENT)).not.toBeDisplayed();
    expect(await dirtyMarks()).toBe(0);
    await browser.execute(() => {
      delete (document.head as { append?: unknown }).append;
    });
    await tabOf("file:1").$(".orca-tab-close").click();
    await expect(tabOf("file:1")).not.toBeExisting();
    // The tree of the pane is read again when another tab is shown, and a press on a row waits for the rows.
    await waitForCount("#orca-files-tree .orca-file", 4);
    await doublePress("a.rs");
    await waitForText("fn main() {}\n");
  });

  it("has the colors in variables of the page, apart from the layout (A-21)", async () => {
    await openFiles();
    await openFileWith(rust("fn a() {}\n"));
    await browser.execute(() => document.documentElement.style.setProperty("--hl-keyword", "rgb(1, 2, 3)"));
    expect(await browser.execute(() => getComputedStyle(document.querySelector(".orca-edit-body .tok-keyword")!).color)).toBe("rgb(1, 2, 3)");
  });

  it("shows and hides the file pane via the 3-row tool layout (group tools in Row 1, pane tools in Row 3; A-18, #1972)", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_terminal_read: ["$"] });
    await expect($("#orca-files")).not.toBeDisplayed();
    await expect($("#orca-files-split")).not.toBeDisplayed();
    expect(await count(".orca-files-toggle")).toBe(0);
    expect(await count(".orca-tabbar .orca-tab-modes")).toBe(0);
    const groupTools = () =>
      browser.execute(() =>
        [...document.querySelectorAll<HTMLElement>("#orca-group-tools .orca-group-tool")]
          .filter((b) => b.getClientRects().length > 0)
          .map((b) => [b.dataset.mode, b.getAttribute("aria-label"), b.getAttribute("aria-pressed"), b.querySelector("svg") !== null]),
      );
    const paneTools = (pane?: string) =>
      browser.execute(
        (p) =>
          [...document.querySelectorAll<HTMLElement>(p ? `.orca-pane[data-pane="${p}"] .orca-pane-tool` : ".orca-pane-tools .orca-pane-tool")]
            .filter((b) => b.getClientRects().length > 0)
            .map((b) => [b.dataset.mode, b.getAttribute("aria-label"), b.getAttribute("aria-pressed"), b.querySelector("svg") !== null]),
        pane,
      );
    expect(await groupTools()).toEqual([
      ["database", "データベース", "false", true],
      ["jira", "Jira", "false", true],
      ["todo", "Todo", "false", true],
    ]);
    expect(await paneTools()).toEqual([
      ["history", "履歴", "false", true],
      ["files", "ファイル", "false", true],
      ["server", "言語サーバー", "false", true],
    ]);
    await mock("orca_files_list", root());
    await selectProject("example-app");
    await filesToggle().click();
    await expect($("#orca-files")).toBeDisplayed();
    await expect($("#orca-files-split")).toBeDisplayed();
    const shown = await fileModeBoxes();
    expect(shown).toHaveLength(6);
    expect(shown.map((b) => [b.label, b.pressed])).toEqual([["履歴", "false"], ["言語サーバー", "false"], ["データベース", "false"], ["Jira", "false"], ["Todo", "false"], ["ファイル", "true"]]);
    expect(await paneTools()).toEqual([
      ["history", "履歴", "false", true],
      ["files", "ファイル", "true", true],
      ["server", "言語サーバー", "false", true],
    ]);
    const box = await browser.execute(() => {
      const r = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return { workRight: r("#orca-work").right, splitLeft: r("#orca-files-split").left, splitRight: r("#orca-files-split").right, filesLeft: r("#orca-files").left, filesRight: r("#orca-files").right, share: r("#orca-files").width / r("#orca-session").width, barTop: r("#orca-files-bar").top, barHeight: r("#orca-files-bar").height, headTop: r("#orca-files-head").top, headBottom: r("#orca-files-head").bottom, tabsTop: r(".orca-tabbar").top, tabs: r(".orca-tabbar").height, lastRight: r("#orca-files-mode-files").right, ptabRight: r("#orca-ptabbar").right, gtoolsRight: r("#orca-group-tools .orca-group-tool[data-mode='todo']").right, paneToolsTop: r(".orca-pane-tools").top, tabsBottom: r(".orca-tabbar").bottom };
    });
    expect(box.workRight).toBeLessThanOrEqual(box.splitLeft + 1);
    expect(box.splitRight).toBeLessThanOrEqual(box.filesLeft + 1);
    expect(box.share).toBeCloseTo(0.25, 2);
    // The upper row of #orca-files is as high as the tab strip and level with it; the heading is under it. The buttons sit at the right end of the row.
    expect(box.barHeight).toBe(box.tabs);
    expect(box.barTop).toBe(box.tabsTop);
    expect(box.headTop).toBeGreaterThanOrEqual(box.barTop + box.barHeight - 1);
    expect(box.lastRight).toBeLessThanOrEqual(box.filesRight);
    expect(box.filesRight - box.lastRight).toBeCloseTo(6, 0);
    // Group tools sit at the right end of #orca-ptabbar, and pane tools sit directly under .orca-tabbar.
    expect(box.ptabRight - box.gtoolsRight).toBeCloseTo(6, 0);
    expect(box.paneToolsTop).toBeCloseTo(box.tabsBottom, 0);
    // Closing via filesToggle resets aria-pressed on pane tools.
    await filesToggle().click();
    await expect($("#orca-files")).not.toBeDisplayed();
    await expect($("#orca-files-split")).not.toBeDisplayed();
    expect(await paneTools()).toEqual([
      ["history", "履歴", "false", true],
      ["files", "ファイル", "false", true],
      ["server", "言語サーバー", "false", true],
    ]);
    // body.menu-todo-off hides the Todo button in #orca-group-tools.
    await browser.execute(() => document.body.classList.add("menu-todo-off"));
    expect((await groupTools()).map(([mode]) => mode)).toEqual(["database", "jira"]);
    await browser.execute(() => document.body.classList.remove("menu-todo-off"));
    expect((await groupTools()).map(([mode]) => mode)).toEqual(["database", "jira", "todo"]);
  });

  it("moves focus between the toolbars and the file pane's top row when opening and closing (A-18, #1972)", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_terminal_read: ["$"] });
    await mock("orca_files_list", root());
    await selectProject("example-app");
    await $(".orca-tabbar [data-tab]").waitForDisplayed();
    // A press from the keyboard is a click on the focused button; the shown terminal would take the keys of WebDriver, so the click is made on the focused button itself.
    const pressFocused = (selector: string) =>
      browser.execute((s) => {
        const b = document.querySelector<HTMLElement>(s)!;
        b.focus();
        b.click();
        const a = document.activeElement as HTMLElement | null;
        return { files: a?.closest("#orca-files") !== null, paneTools: a?.closest(".orca-pane-tools") !== null, groupTools: a?.closest("#orca-group-tools") !== null, id: a?.id ?? "", mode: a?.dataset.mode ?? "" };
      }, selector);
    const shown = await pressFocused('.orca-pane-tools .orca-pane-tool[data-mode="files"]');
    await expect($("#orca-files")).toBeDisplayed();
    expect(shown).toEqual({ files: true, paneTools: false, groupTools: false, id: "orca-files-mode-files", mode: "" });
    const hidden = await pressFocused("#orca-files-mode-files");
    await expect($("#orca-files")).not.toBeDisplayed();
    expect(hidden).toEqual({ files: false, paneTools: true, groupTools: false, id: "", mode: "files" });
    // Group tool opens and returns focus to #orca-group-tools on close.
    const dbShown = await pressFocused('#orca-group-tools .orca-group-tool[data-mode="database"]');
    await expect($("#orca-files")).toBeDisplayed();
    expect(dbShown).toEqual({ files: true, paneTools: false, groupTools: false, id: "orca-files-mode-database", mode: "" });
    await expect($('#orca-group-tools .orca-group-tool[data-mode="database"]')).toHaveAttribute("aria-pressed", "true");
    const dbHidden = await pressFocused("#orca-files-mode-database");
    await expect($("#orca-files")).not.toBeDisplayed();
    expect(dbHidden).toEqual({ files: false, paneTools: false, groupTools: true, id: "orca-group-tool-database", mode: "database" });
    await expect($('#orca-group-tools .orca-group-tool[data-mode="database"]')).toHaveAttribute("aria-pressed", "false");
  });

  it("opens, switches, and toggles file pane modes via pane tools and group tools (A-18, #1972)", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_terminal_read: ["$"], orca_files_list: root(), orca_files_ignored: rootIgnored, ...historyFixtures() });
    await selectProject("example-app");
    await expect(selectedTab()).toBeDisplayed();
    await expect($("#orca-files")).not.toBeDisplayed();
    // Pressing history in .orca-pane-tools opens #orca-files on history and sets aria-pressed.
    await $('.orca-pane-tools .orca-pane-tool[data-mode="history"]').click();
    await expect($("#orca-files")).toBeDisplayed();
    await expect(paneMode("履歴")).toHaveAttribute("aria-pressed", "true");
    await expect(paneMode("ファイル")).toHaveAttribute("aria-pressed", "false");
    await expect($('.orca-pane-tools .orca-pane-tool[data-mode="history"]')).toHaveAttribute("aria-pressed", "true");
    await expect($("#orca-history")).toBeDisplayed();
    await expect($("#orca-files-tree")).not.toBeDisplayed();
    // Pressing the active history button again closes the pane.
    await $('.orca-pane-tools .orca-pane-tool[data-mode="history"]').click();
    await expect($("#orca-files")).not.toBeDisplayed();
    // Pressing files opens files; pressing jira switches to jira and syncs aria-pressed across both toolbars.
    await $('.orca-pane-tools .orca-pane-tool[data-mode="files"]').click();
    await expect($("#orca-files")).toBeDisplayed();
    await expect($("#orca-files-tree")).toBeDisplayed();
    await expect($('.orca-pane-tools .orca-pane-tool[data-mode="files"]')).toHaveAttribute("aria-pressed", "true");
    await $('#orca-group-tools .orca-group-tool[data-mode="jira"]').click();
    await expect($("#orca-jira")).toBeDisplayed();
    await expect($('.orca-pane-tools .orca-pane-tool[data-mode="files"]')).toHaveAttribute("aria-pressed", "false");
    await expect($('#orca-group-tools .orca-group-tool[data-mode="jira"]')).toHaveAttribute("aria-pressed", "true");
    // Pressing active jira in #orca-group-tools toggles #orca-files closed.
    await $('#orca-group-tools .orca-group-tool[data-mode="jira"]').click();
    await expect($("#orca-files")).not.toBeDisplayed();
    await expect($('#orca-group-tools .orca-group-tool[data-mode="jira"]')).toHaveAttribute("aria-pressed", "false");
  });

  it("renders .orca-pane-tools under every split pane's tab bar and focuses that pane when clicked (#1972)", async () => {
    const two = orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "zsh")] });
    const side = layout({ kind: "split", direction: "row", children: [pane("p1", [claude]), pane("p2", [zsh])], sizes: [0.5, 0.5] }, "p1");
    await openOrca(two, { orca_terminal_read: ["$"], orca_panes: side, orca_files_list: root(), orca_files_ignored: rootIgnored });
    await selectProject("example-app");
    await waitForCount(".orca-pane", 2);
    await expect($('.orca-pane[data-pane="p1"] .orca-pane-tools')).toBeDisplayed();
    await expect($('.orca-pane[data-pane="p2"] .orca-pane-tools')).toBeDisplayed();
    // The three tools sit at the right end of each row: the last one (language server) ends within 6 px of the row's right edge.
    for (const p of ["p1", "p2"]) {
      const gap = await browser.execute((id: string) => {
        const row = document.querySelector(`.orca-pane[data-pane="${id}"] .orca-pane-tools`) as HTMLElement;
        const last = row.querySelector<HTMLElement>('.orca-pane-tool[data-mode="server"]') as HTMLElement;
        return row.getBoundingClientRect().right - last.getBoundingClientRect().right;
      }, p);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(6);
    }
    await expect($('.orca-pane[data-pane="p1"]')).toHaveAttribute("data-focused", "true");
    await expect($('.orca-pane[data-pane="p2"]')).toHaveAttribute("data-focused", "false");
    // Open files from p1: p1's files tool is pressed, p2's is not.
    await $('.orca-pane[data-pane="p1"] .orca-pane-tool[data-mode="files"]').click();
    await expect($("#orca-files")).toBeDisplayed();
    await expect($('.orca-pane[data-pane="p1"] .orca-pane-tool[data-mode="files"]')).toHaveAttribute("aria-pressed", "true");
    await expect($('.orca-pane[data-pane="p2"] .orca-pane-tool[data-mode="files"]')).toHaveAttribute("aria-pressed", "false");
    // Clicking p2's files tool focuses p2 and keeps #orca-files open (switching pressed state to p2).
    const sideP2 = layout({ kind: "split", direction: "row", children: [pane("p1", [claude]), pane("p2", [zsh])], sizes: [0.5, 0.5] }, "p2");
    await mock("orca_panes", sideP2);
    await $('.orca-pane[data-pane="p2"] .orca-pane-tool[data-mode="files"]').click();
    await expect($("#orca-files")).toBeDisplayed();
    await expect($('.orca-pane[data-pane="p1"]')).toHaveAttribute("data-focused", "false");
    await expect($('.orca-pane[data-pane="p2"]')).toHaveAttribute("data-focused", "true");
    await expect($('.orca-pane[data-pane="p1"] .orca-pane-tool[data-mode="files"]')).toHaveAttribute("aria-pressed", "false");
    await expect($('.orca-pane[data-pane="p2"] .orca-pane-tool[data-mode="files"]')).toHaveAttribute("aria-pressed", "true");
    // Closing #orca-files returns DOM focus to the focused pane (p2)'s files tool.
    await $("#orca-files-mode-files").click();
    await expect($("#orca-files")).not.toBeDisplayed();
    const active = await browser.execute(() => {
      const a = document.activeElement as HTMLElement | null;
      return { pane: a?.closest<HTMLElement>(".orca-pane")?.dataset.pane ?? null, mode: a?.dataset.mode ?? null };
    });
    expect(active).toEqual({ pane: "p2", mode: "files" });
    await expect($('.orca-pane[data-pane="p2"]')).toHaveAttribute("data-focused", "true");
  });

  it("shows the heading of the selected session's worktree, reads its root, and draws the folders first, with the ignored ones in italics once git has answered", async () => {
    await openFiles({ orca_files_ignored: holds });
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
    await waitForCount("#orca-files-tree .orca-file", 4);
    expect(await callsOf("orca_files_list")).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
    // The folder is drawn while git has not answered: nothing is marked yet, and the question is the entries of the list in its order.
    expect(await waitForCalls("orca_files_ignored")).toEqual([{ path: "/work/example-app", paths: ["src", "target", "a.rs", "b.log"], environment: null }]);
    const kinds = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-file")].map((e) => [e.dataset.kind, e.dataset.ignored]));
    expect(await kinds()).toEqual([["dir", "false"], ["dir", "false"], ["file", "false"], ["file", "false"]]);
    await release("orca_files_ignored", rootIgnored);
    await browser.waitUntil(async () => (await isIgnored("b.log")) === "true", { timeoutMsg: "the ignored mark never came" });
    expect(await kinds()).toEqual([["dir", "false"], ["dir", "true"], ["file", "false"], ["file", "true"]]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
    const look = await browser.execute(() => {
      const style = (path: string) => getComputedStyle(document.querySelector(`.orca-file[data-path="${path}"] .orca-file-name`)!);
      const row = (path: string) => getComputedStyle(document.querySelector(`.orca-file[data-path="${path}"]`)!);
      return { plain: style("a.rs").fontStyle, ignored: style("b.log").fontStyle, plainOpacity: row("a.rs").opacity, ignoredOpacity: row("b.log").opacity };
    });
    expect(look).toEqual({ plain: "normal", ignored: "italic", plainOpacity: "1", ignoredOpacity: "0.55" });
  });

  it("marks nothing when git cannot answer, and shows no message for it", async () => {
    await openFiles({ orca_files_ignored: rejects("Orca に接続できません") });
    await waitForCount("#orca-files-tree .orca-file", 4);
    await waitForCalls("orca_files_ignored");
    await settle();
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
    expect(await isIgnored("target")).toBe("false");
    expect(await count("#orca-files-tree .orca-file-note")).toBe(0);
  });

  // A-39: the entries that differ from HEAD. Rust asks git (unit tests); here the screen is checked: the question, the colors, the marks at the right end, and when they are drawn.
  const changedRoot = () => dirOf("", [["src", true], ["lib", true], ["a.rs", false], ["b.rs", false], ["c.rs", false]]);
  const changedMarks = () => [change("src", "changed"), change("lib", "new"), change("a.rs", "changed"), change("b.rs", "new")];

  it("asks which entries differ from HEAD after the folder is drawn, and draws them in the color of their kind with M, U and a dot at the right end, and the others as they were (A-39)", async () => {
    await openFiles({ orca_files_list: changedRoot(), orca_files_ignored: [], orca_files_changes: holds });
    await waitForCount("#orca-files-tree .orca-file", 5);
    // The folder is drawn while git has not answered: nothing is marked yet, and the question is the entries of the list in its order.
    expect(await waitForCalls("orca_files_changes")).toEqual([{ path: "/work/example-app", paths: ["src", "lib", "a.rs", "b.rs", "c.rs"], environment: null }]);
    expect(await count(".orca-file[data-change]")).toBe(0);
    expect(await count(".orca-file-git")).toBe(0);
    await release("orca_files_changes", changedMarks());
    await browser.waitUntil(async () => (await gitLook("a.rs")).change === "changed", { timeoutMsg: "the change mark never came" });
    expect(await names()).toEqual(["src", "lib", "a.rs", "b.rs", "c.rs"]);
    const [a, b, c, src, lib] = [await gitLook("a.rs"), await gitLook("b.rs"), await gitLook("c.rs"), await gitLook("src"), await gitLook("lib")];
    // A file: the name and the icon in the color, not bold, and M or U at the right end in the same color.
    expect([a.change, a.name, a.icon, a.weight, a.git?.text, a.git?.color]).toEqual(["changed", WARN, WARN, "400", "M", WARN]);
    expect([b.change, b.name, b.icon, b.weight, b.git?.text, b.git?.color]).toEqual(["new", INS, INS, "400", "U", INS]);
    expect(a.git!.fromEnd).toBeGreaterThanOrEqual(7);
    expect(a.git!.fromEnd).toBeLessThanOrEqual(11);
    // A folder with a difference inside: the same colors and a dot (a filled circle with no text) at the right end.
    expect([src.change, src.name, src.icon, src.git?.text, src.git?.fill]).toEqual(["changed", WARN, WARN, "", WARN]);
    expect([lib.change, lib.name, lib.icon, lib.git?.text, lib.git?.fill]).toEqual(["new", INS, INS, "", INS]);
    expect([src.git!.width, src.git!.height, src.git!.radius]).toEqual([6, 6, "50%"]);
    expect(src.git!.fromEnd).toBeGreaterThanOrEqual(7);
    expect(src.git!.fromEnd).toBeLessThanOrEqual(13);
    // An entry with no difference has no mark and keeps the colors of every row.
    expect(c.change).toBeNull();
    expect(c.git).toBeNull();
    expect([c.name, c.icon]).not.toContain(WARN);
    expect([c.name, c.icon]).not.toContain(INS);
    expect(await names()).toEqual(["src", "lib", "a.rs", "b.rs", "c.rs"]);
  });

  it("keeps the colors and the marks white on the selected rows, and gives them back when the rows are not selected (A-39)", async () => {
    await openFiles({ orca_files_list: changedRoot(), orca_files_ignored: [], orca_files_changes: changedMarks() });
    await browser.waitUntil(async () => (await gitLook("a.rs")).change === "changed", { timeoutMsg: "the change mark never came" });
    await metaPress("a.rs");
    await metaPress("lib");
    const [a, lib] = [await gitLook("a.rs"), await gitLook("lib")];
    expect([a.name, a.icon, a.git?.color, a.background]).toEqual([WHITE, WHITE, WHITE, "rgb(30, 123, 82)"]);
    expect([lib.name, lib.icon, lib.git?.fill, lib.background]).toEqual([WHITE, WHITE, WHITE, "rgb(30, 123, 82)"]);
    // The mark of the kind is still there under the selection.
    expect([a.change, a.git?.text, lib.change]).toEqual(["changed", "M", "new"]);
    await metaPress("a.rs");
    expect((await gitLook("a.rs")).name).toBe(WARN);
    expect((await gitLook("lib")).name).toBe(WHITE);
  });

  it("draws a changed file that is open in the editor in the color of its kind on the open row's ground (A-39)", async () => {
    await openFiles({ orca_files_changes: [change("a.rs", "changed")] });
    await openA();
    await browser.waitUntil(async () => (await gitLook("a.rs")).change === "changed", { timeoutMsg: "the change mark never came" });
    await expect(row("a.rs")).toHaveAttribute("data-open", "true");
    const a = await gitLook("a.rs");
    expect([a.name, a.icon, a.background, a.git?.text]).toEqual([WARN, WARN, "rgb(227, 244, 234)", "M"]);
  });

  it("keeps the faint italics of an ignored entry that also differs from HEAD (A-39)", async () => {
    await openFiles({ orca_files_changes: [change("b.log", "new"), change("target", "changed")] });
    await browser.waitUntil(async () => (await isIgnored("b.log")) === "true", { timeoutMsg: "the ignored mark never came" });
    await browser.waitUntil(async () => (await gitLook("b.log")).change === "new", { timeoutMsg: "the change mark never came" });
    const log = await gitLook("b.log");
    expect([log.style, log.opacity, log.name, log.git?.text]).toEqual(["italic", "0.55", INS, "U"]);
    const plain = await gitLook("a.rs");
    expect([plain.style, plain.opacity, plain.change]).toEqual(["normal", "1", null]);
  });

  it("marks nothing when git cannot tell the differences, and shows no message for it (A-39)", async () => {
    await openFiles({ orca_files_changes: rejects("Orca に接続できません") });
    await waitForCount("#orca-files-tree .orca-file", 4);
    await waitForCalls("orca_files_changes");
    await browser.waitUntil(async () => (await isIgnored("b.log")) === "true", { timeoutMsg: "the ignored mark never came" });
    await settle();
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
    expect(await count(".orca-file[data-change]")).toBe(0);
    expect(await count(".orca-file-git")).toBe(0);
    expect(await count("#orca-files-tree .orca-file-note")).toBe(0);
    await expect($(CARDS)).not.toExist();
  });

  it("keeps the change marks through a read again until git answers, replaces them with the answer, and keeps them when git cannot answer (A-39)", async () => {
    await openFiles({ orca_files_changes: [change("a.rs", "changed")] });
    await browser.waitUntil(async () => (await gitLook("a.rs")).change === "changed", { timeoutMsg: "the change mark never came" });
    const marks = await mock("orca_files_changes", holds);
    await focusBack();
    expect(await waitForCalls(marks)).toEqual([{ path: "/work/example-app", paths: ["src", "target", "a.rs", "b.log"], environment: null }]);
    await settle();
    expect((await gitLook("a.rs")).change).toBe("changed");
    // The answer replaces the marks: a.rs is no longer named.
    await release(marks, [change("src", "new")]);
    await browser.waitUntil(async () => (await gitLook("a.rs")).change === null, { timeoutMsg: "the answer never replaced the marks" });
    expect((await gitLook("src")).change).toBe("new");
    expect(await count(".orca-file-git")).toBe(1);
    // An answer that fails leaves the kept marks.
    const failing = await mock("orca_files_changes", rejects("Orca に接続できません"));
    await focusBack();
    await waitForCalls(failing);
    await settle();
    expect((await gitLook("src")).change).toBe("new");
  });

  it("asks for the differences by the clock too, a folder that holds the same entries included, and not for its ignore marks (A-39)", async () => {
    await openFiles(timers({ orcaClock: 1000 }));
    await waitForCount("#orca-files-tree .orca-file", 4);
    await browser.waitUntil(async () => (await isIgnored("b.log")) === "true", { timeoutMsg: "the ignored mark never came" });
    const ignored = await mock("orca_files_ignored", rootIgnored);
    const marks = await mock("orca_files_changes", [change("a.rs", "changed")]);
    // A file was edited outside the app: the same entries, and the mark comes with no return of the focus.
    await browser.waitUntil(async () => (await gitLook("a.rs")).change === "changed", { timeoutMsg: "the clock never asked for the differences" });
    await mock("orca_files_changes", []);
    await browser.waitUntil(async () => (await gitLook("a.rs")).change === null, { timeoutMsg: "the clock never took the mark off" });
    expect(await callsOf(ignored)).toEqual([]);
    expect(await callsOf(marks)).not.toEqual([]);
  });

  it("asks for the differences of a folder that is opened, after it is drawn, and not of a folder that the list marked as ignored (A-39)", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const marks = await mock("orca_files_changes", [change("src/lib", "changed"), change("src/gen.rs", "new")]);
    await mock("orca_files_list", dirOf("src", [["lib", true], ["gen.rs", false]]));
    await row("src").click();
    expect(await waitForCalls(marks)).toEqual([{ path: "/work/example-app", paths: ["src/lib", "src/gen.rs"], environment: null }]);
    await browser.waitUntil(async () => (await gitLook("src/gen.rs")).change === "new", { timeoutMsg: "the change mark never came" });
    expect((await gitLook("src/lib")).git?.text).toBe("");
    await browser.waitUntil(async () => (await isIgnored("target")) === "true", { timeoutMsg: "the ignored mark never came" });
    const none = await mock("orca_files_changes", []);
    await mock("orca_files_list", dirOf("target", [["debug", true, true]]));
    await row("target").click();
    await waitForCount("#orca-files-tree .orca-file", 7);
    await settle();
    expect(await callsOf(none)).toEqual([]);
    expect(await count('.orca-file[data-path="target/debug"][data-change]')).toBe(0);
  });

  it("drops the change marks that come after another worktree's tree took the place (A-39)", async () => {
    const value = orcaOverview(sample(), [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" })], {
      terminals: [orcaTerminal("example-app", "zsh", { path: "/work/example-app-b", branch: "feat/b" })],
    });
    await openFiles({ orca_files_changes: holds }, value);
    await waitForCount("#orca-files-tree .orca-file", 4);
    await waitForCalls("orca_files_changes");
    const list = await mock("orca_files_list", dirOf("", [["target", true]]));
    await tabOf(zsh).$(".orca-tab-btn").click();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/b");
    await waitForCalls(list);
    await browser.waitUntil(async () => (await names()).join() === "target", { timeoutMsg: "the tree of the other worktree never showed" });
    // The answer for the first worktree comes now, and names a path the new tree has too.
    await release("orca_files_changes", [change("target", "changed")]);
    await settle();
    expect((await gitLook("target")).change).toBeNull();
  });

  // A-18: the icon of a file is the one Rust names (`icon`): the SVG of JetBrains' that the app holds, as an image of its own origin; a file with no icon and a folder keep the line drawing.
  it("draws the icon Rust names for a file as an image of the app's own, and the line drawing for a file with none and for a folder", async () => {
    await openFiles({ orca_files_list: dirOf("", [["src", true], ["user.rb", false, false, "ruby"], ["notes.txt", false]]), orca_files_ignored: [] });
    await waitForCount("#orca-files-tree .orca-file", 3);
    const looks = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#orca-files-tree .orca-file")].map((node) => {
        const image = node.querySelector<HTMLImageElement>(".orca-file-ic img");
        return { path: node.dataset.path, images: node.querySelectorAll(".orca-file-ic img").length, lines: node.querySelectorAll(".orca-file-ic svg").length, src: image?.getAttribute("src") ?? null, loaded: (image?.naturalWidth ?? 0) > 0, alt: image?.alt ?? null, draggable: image?.draggable ?? null };
      }),
    );
    expect(looks).toEqual([
      { path: "src", images: 0, lines: 1, src: null, loaded: false, alt: null, draggable: null },
      { path: "user.rb", images: 1, lines: 0, src: "vendor/jetbrains-icons/ruby.svg", loaded: true, alt: "", draggable: false },
      { path: "notes.txt", images: 0, lines: 1, src: null, loaded: false, alt: null, draggable: null },
    ]);
  });

  it("reads a folder when it is pressed the first time, and draws it from what was read when it is opened again", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const list = await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "src", ignored: false, environment: null }]);
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    expect(await names()).toEqual(["src", "lib", "main.rs", "target", "a.rs", "b.log"]);
    // A child is one level in.
    const depths = await browser.execute(() => ["src", "src/lib"].map((p) => document.querySelector<HTMLElement>(`.orca-file[data-path="${p}"]`)!.style.getPropertyValue("--depth")));
    expect(depths).toEqual(["0", "1"]);
    await row("src").click();
    await expect(row("src")).toHaveAttribute("aria-expanded", "false");
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
    // Opened again, it is drawn at once from the list that is held: neither the folder nor its marks are asked for again.
    const marks = await mock("orca_files_ignored", ["src/lib"]);
    await row("src").click();
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    expect(await names()).toEqual(["src", "lib", "main.rs", "target", "a.rs", "b.log"]);
    await settle();
    expect(await callsOf(list)).toHaveLength(1);
    expect(await callsOf(marks)).toEqual([]);
  });

  it("has no reload button in the heading of the pane, for the files or for the history", async () => {
    await openFiles(historyFixtures());
    await waitForCount("#orca-files-tree .orca-file", 4);
    await expect($("#orca-files-title")).toBeDisplayed();
    expect(await count("#orca-files-head button:not(.orca-branch-btn)")).toBe(0);
    expect(await count("#orca-files-reload")).toBe(0);
    await paneMode("履歴").click();
    expect(await count("#orca-files-reload")).toBe(0);
  });

  it("reads the root and the open folders again when the window gets the focus back", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["lib", true]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 5);
    const list = await mock("orca_files_list", dirOf("", [["src", true], ["new.rs", false]]));
    await focusBack();
    const calls = await waitForCalls(list, 2);
    expect(calls).toEqual([
      { path: "/work/example-app", dir: "", ignored: false, environment: null },
      { path: "/work/example-app", dir: "src", ignored: false, environment: null },
    ]);
  });

  it("asks for the differences of the root and of the open folders in one call when the tree is read again (A-39)", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["lib", true], ["gen.rs", false]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
    const marks = await mock("orca_files_changes", [change("src/gen.rs", "new")]);
    // The root first, alone, then `src`: each is answered with its own entries.
    const list = await mock("orca_files_list", holds);
    await focusBack();
    await waitForCalls(list);
    await release(list, root());
    await waitForCalls(list, 2);
    await release(list, dirOf("src", [["lib", true], ["gen.rs", false]]));
    expect(await waitForCalls(marks)).toEqual([{ path: "/work/example-app", paths: ["src", "target", "a.rs", "b.log", "src/lib", "src/gen.rs"], environment: null }]);
    await browser.waitUntil(async () => (await gitLook("src/gen.rs")).change === "new", { timeoutMsg: "the change mark never came" });
    await settle();
    expect(await callsOf(marks)).toHaveLength(1);
  });

  it("reads nothing at the return of the focus while the file pane is hidden or the history is shown, and not a second time while a read is on its way", async () => {
    await openFiles(historyFixtures());
    await waitForCount("#orca-files-tree .orca-file", 4);
    const list = await mock("orca_files_list", holds);
    await focusBack();
    await waitForCalls(list);
    await focusBack();
    await settle();
    expect(await callsOf(list)).toHaveLength(1);
    await release(list, root());
    await settle();
    const again = await mock("orca_files_list", root());
    await paneMode("履歴").click();
    await waitForCount("#orca-history-list .orca-commit", 3);
    await focusBack();
    await settle();
    expect(await callsOf(again)).toEqual([]);
    await paneMode("ファイル").click();
    await filesToggle().click();
    await expect($("#orca-files")).not.toBeDisplayed();
    await focusBack();
    await settle();
    expect(await callsOf(again)).toEqual([]);
  });

  it("reads the root alone first, then the open folders again side by side, not one after the other", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["lib", true]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 5);
    await mock("orca_files_list", dirOf("src/lib", [["x", false]]));
    await row("src/lib").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
    const list = await mock("orca_files_list", holds);
    await focusBack();
    // Only the root is on its way while it has not been answered.
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await settle();
    expect(await callsOf(list)).toHaveLength(1);
    await release(list, dirOf("", [["src", true], ["target", true]]));
    // Both folders are on their way while neither has been answered.
    expect(await waitForCalls(list, 3)).toEqual([
      { path: "/work/example-app", dir: "", ignored: false, environment: null },
      { path: "/work/example-app", dir: "src", ignored: false, environment: null },
      { path: "/work/example-app", dir: "src/lib", ignored: false, environment: null },
    ]);
    await release(list, dirOf("src", [["lib", true]]));
    await release(list, dirOf("src/lib", [["y", false]]));
    await browser.waitUntil(async () => (await names()).join() === "src,lib,y,target", { timeoutMsg: "the reads never drew" });
  });

  it("reads at most 16 folders at once, after the root, when the focus comes back", async () => {
    const folders = Array.from({ length: 17 }, (_, i) => `d${i}`);
    await openFiles({ orca_files_list: dirOf("", folders.map((f) => [f, true])) });
    await waitForCount("#orca-files-tree .orca-file", 17);
    for (const f of folders) {
      const list = await mock("orca_files_list", dirOf(f, [["x", false]]));
      await row(f).click();
      await waitForCalls(list);
    }
    await waitForCount("#orca-files-tree .orca-file", 34);
    const list = await mock("orca_files_list", holds);
    await focusBack();
    await waitForCalls(list);
    await settle();
    expect(await callsOf(list)).toHaveLength(1);
    await release(list, dirOf("", folders.map((f) => [f, true])));
    await waitForCalls(list, 17);
    await settle();
    expect(await callsOf(list)).toHaveLength(17);
    // One answer frees one place, and the last folder is read.
    await release(list, dirOf("d0", [["x", false]]));
    expect(await waitForCalls(list, 18)).toHaveLength(18);
  });

  it("keeps the ignored marks through a read again until git answers, and keeps them when git cannot", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await browser.waitUntil(async () => (await isIgnored("b.log")) === "true", { timeoutMsg: "the ignored mark never came" });
    const marks = await mock("orca_files_ignored", holds);
    await focusBack();
    await waitForCalls(marks);
    await settle();
    expect(await isIgnored("b.log")).toBe("true");
    expect(await isIgnored("target")).toBe("true");
    expect(await isIgnored("a.rs")).toBe("false");
    // The answer replaces the marks: b.log is no longer named.
    await release(marks, ["target"]);
    await browser.waitUntil(async () => (await isIgnored("b.log")) === "false", { timeoutMsg: "the answer never replaced the marks" });
    expect(await isIgnored("target")).toBe("true");
    // An answer that fails leaves the kept marks.
    const failing = await mock("orca_files_ignored", rejects("Orca に接続できません"));
    await focusBack();
    await waitForCalls(failing);
    await settle();
    expect(await isIgnored("target")).toBe("true");
  });

  it("reads a folder that was closed again after the focus came back, because the read dropped it", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["lib", true]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 5);
    await row("src").click();
    await expect(row("src")).toHaveAttribute("aria-expanded", "false");
    const list = await mock("orca_files_list", dirOf("", [["src", true], ["target", true]]));
    await focusBack();
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await browser.waitUntil(async () => (await names()).join() === "src,target", { timeoutMsg: "the root never drew" });
    const inner = await mock("orca_files_list", dirOf("src", [["new.rs", false]]));
    await row("src").click();
    expect(await waitForCalls(inner)).toEqual([{ path: "/work/example-app", dir: "src", ignored: false, environment: null }]);
    await browser.waitUntil(async () => (await names()).join() === "src,new.rs,target", { timeoutMsg: "the folder was not read again" });
  });

  it("does not ask for the ignore marks of a folder that the list marked as ignored", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await browser.waitUntil(async () => (await isIgnored("target")) === "true", { timeoutMsg: "the ignored mark never came" });
    const marks = await mock("orca_files_ignored", []);
    const list = await mock("orca_files_list", dirOf("target", [["debug", true, true]]));
    await row("target").click();
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "target", ignored: true, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 5);
    expect(await isIgnored("target/debug")).toBe("true");
    // A folder in it is ignored as well, and is read as one.
    const inner = await mock("orca_files_list", dirOf("target/debug", [["x", false, true]]));
    await row("target/debug").click();
    expect(await waitForCalls(inner)).toEqual([{ path: "/work/example-app", dir: "target/debug", ignored: true, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 6);
    await settle();
    expect(await callsOf(marks)).toEqual([]);
  });

  it("asks for the ignore marks of a folder that is opened, after it is drawn", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const marks = await mock("orca_files_ignored", ["src/gen.rs"]);
    await mock("orca_files_list", dirOf("src", [["lib", true], ["gen.rs", false]]));
    await row("src").click();
    expect(await waitForCalls(marks)).toEqual([{ path: "/work/example-app", paths: ["src/lib", "src/gen.rs"], environment: null }]);
    await browser.waitUntil(async () => (await isIgnored("src/gen.rs")) === "true", { timeoutMsg: "the ignored mark never came" });
    expect(await isIgnored("src/lib")).toBe("false");
  });

  it("drops the ignore marks that come after another worktree's tree took the place", async () => {
    const value = orcaOverview(sample(), [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" })], {
      terminals: [orcaTerminal("example-app", "zsh", { path: "/work/example-app-b", branch: "feat/b" })],
    });
    await openFiles({ orca_files_ignored: holds }, value);
    await waitForCount("#orca-files-tree .orca-file", 4);
    await waitForCalls("orca_files_ignored");
    const list = await mock("orca_files_list", dirOf("", [["target", true]]));
    await tabOf(zsh).$(".orca-tab-btn").click();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/b");
    await waitForCalls(list);
    await browser.waitUntil(async () => (await names()).join() === "target", { timeoutMsg: "the tree of the other worktree never showed" });
    // The answer for the first worktree comes now, and names a path the new tree has too.
    await release("orca_files_ignored", ["target"]);
    await settle();
    expect(await isIgnored("target")).toBe("false");
  });

  it("shows another worktree's tree, and its name, when another tab is selected", async () => {
    const value = orcaOverview(sample(), [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" })], {
      terminals: [orcaTerminal("example-app", "zsh", { path: "/work/example-app-b", branch: "feat/b" })],
    });
    await openFiles({}, value);
    await waitForCount("#orca-files-tree .orca-file", 4);
    const list = await mock("orca_files_list", dirOf("", [["only-b.rs", false]]));
    await tabOf(zsh).$(".orca-tab-btn").click();
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/b");
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app-b", dir: "", ignored: false, environment: null }]);
    await browser.waitUntil(async () => (await names()).join() === "only-b.rs", { timeoutMsg: "the tree of the other worktree never showed" });
  });

  // example-idle has no session (so no tab), and lists a worktree that is not the main one before the main one; example-app has a Claude session in a worktree that is not the main one.
  const withIdle = (extra: Record<string, unknown> = {}, more: ReturnType<typeof orcaWorktree>[] = []) =>
    orcaOverview(
      [orcaRow("example-app", "feat/b", "Write the docs", { path: "/work/example-app-b" })],
      [
        orcaWorktree("example-app", "main"),
        orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" }),
        orcaWorktree("example-idle", "feat/z", { path: "/work/example-idle-z" }),
        orcaWorktree("example-idle", "main"),
        ...more,
      ],
      extra,
    );

  // example-idle is not running (A-8), so the list keeps it under the link until the link is pressed.
  const pickIdle = async () => {
    await $("#orca-list .orca-stopped-toggle").click();
    await selectProject("example-idle");
  };

  it("shows the main worktree of the selected project when it has no tab, and the selected tab's worktree once a project with a tab is selected", async () => {
    await openOrca(withIdle(), { orca_terminal_read: ["$"], orca_files_list: root() });
    await pickIdle();
    await expect($(".orca-empty")).toHaveText("セッションはありません");
    await filesToggle().click();
    await expect($("#orca-files-title")).toHaveText("example-idle ・ main");
    await waitForCount("#orca-files-tree .orca-file", 4);
    expect(await callsOf("orca_files_list")).toEqual([{ path: "/work/example-idle", dir: "", ignored: false, environment: null }]);
    const list = await mock("orca_files_list", dirOf("", [["only-b.rs", false]]));
    await selectProject("example-app");
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/b");
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app-b", dir: "", ignored: false, environment: null }]);
    await browser.waitUntil(async () => (await names()).join() === "only-b.rs", { timeoutMsg: "the tree of the selected tab never showed" });
  });

  it("opens a file of the main worktree in a tab when the project has no tab", async () => {
    await openOrca(withIdle(), { orca_terminal_read: ["$"], orca_files_list: root(), editor_settings: { autosaveMs: 100 } });
    await pickIdle();
    await filesToggle().click();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const read = await mock("orca_file_read", text("fn main() {}\n"));
    await doublePress("a.rs");
    expect(await waitForCalls(read)).toEqual([{ path: "/work/example-idle", relative: "a.rs", environment: null }]);
    await expect(selectedTab().$(".orca-tab-title")).toHaveText("a.rs");
    await expect($("#orca-files-title")).toHaveText("example-idle ・ main");
  });

  it("keeps the open folders and does not read the root again when the first file of a project with no tab is opened", async () => {
    await openOrca(withIdle(), { orca_terminal_read: ["$"], orca_files_list: root(), editor_settings: { autosaveMs: 100 } });
    await pickIdle();
    await filesToggle().click();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const inner = await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await waitForCalls(inner);
    await waitForCount("#orca-files-tree .orca-file", 6);
    const list = await mock("orca_files_list", root());
    const read = await mock("orca_file_read", text("fn main() {}\n"));
    await doublePress("src/main.rs");
    expect(await waitForCalls(read)).toEqual([{ path: "/work/example-idle", relative: "src/main.rs", environment: null }]);
    await expect(selectedTab().$(".orca-tab-title")).toHaveText("main.rs");
    await expect($("#orca-files-title")).toHaveText("example-idle ・ main");
    expect(await names()).toEqual(["src", "lib", "main.rs", "target", "a.rs", "b.log"]);
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    expect(await callsOf(list)).toEqual([]);
  });

  it("reads a saved environment's files with its name", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio), { orca_terminal_read: ["$"], orca_files_list: root() });
    await selectProject("example-app");
    await filesToggle().click();
    await waitForCount("#orca-files-tree .orca-file", 4);
    expect(await callsOf("orca_files_list")).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: "Studio" }]);
    // The differences from HEAD (A-39) are asked at the same place.
    expect(await waitForCalls("orca_files_changes")).toEqual([{ path: "/work/example-app", paths: ["src", "target", "a.rs", "b.log"], environment: "Studio" }]);
  });

  it("shows the message of a root that cannot be read, and of a folder that cannot, on a card", async () => {
    await openFiles({ orca_files_list: rejects("Orca に接続できません") });
    await waitForCard("Orca に接続できません");
    expect(await count("#orca-files-tree .orca-file-note")).toBe(0);
    await mock("orca_files_list", root());
    // The next return of the focus reads the root that failed again.
    await focusBack();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", rejects("ファイルが見つかりません"));
    await row("src").click();
    await waitForCard("ファイルが見つかりません");
    expect(await count("#orca-files-tree .orca-file-note")).toBe(0);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
  });

  it("says how many more entries a folder holds than were listed", async () => {
    await openFiles({ orca_files_list: { ...dirOf("", [["a.rs", false]]), total: 5001 } });
    await expect($("#orca-files-tree .orca-file-note")).toHaveText("ほか 5000 件");
  });

  it("opens a file in a tab with a file mark on a double press, selects it, and colors the file in the tree", async () => {
    await openFiles();
    const read = await mock("orca_file_read", text("fn main() {}\n"));
    await waitForCount("#orca-files-tree .orca-file", 4);
    // A single press only selects: nothing is read.
    await row("a.rs").click();
    expect(await callsOf(read)).toEqual([]);
    await expect(row("a.rs")).toHaveAttribute("data-open", "false");
    await doublePress("a.rs");
    expect(await waitForCalls(read)).toEqual([{ path: "/work/example-app", relative: "a.rs", environment: null }]);
    await expect(tabOf("file:1")).toBeExisting();
    await expect(selectedTab().$(".orca-tab-title")).toHaveText("a.rs");
    expect(await count('.orca-tabs [data-tab="file:1"] .orca-file-tab-ic')).toBe(1);
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
    await waitForText("fn main() {}\n");
    await expect($(".orca-edit-path")).toHaveText("a.rs");
    await expect($(".orca-term")).not.toBeDisplayed();
    await expect(row("a.rs")).toHaveAttribute("data-open", "true");
    // The tab was asked for as one of the project's tabs.
    const asked = (await callsOf("orca_panes")).map((c) => (c as { tabs: string[] }).tabs);
    expect(asked[asked.length - 1]).toEqual([claude, "file:1"]);
    // The heading still names the worktree, with the file selected.
    await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
    expect(await browser.execute(() => document.activeElement?.classList.contains("cm-content"))).toBe(true);
  });


  it("adds the window and the two copies, the copies after a line, to the menu of the tab of a file under the split, with a line icon on each row and no colored dot (A-17, A-46)", async () => {
    await openFiles();
    await openA();
    await stubClipboard();
    await rightClickTab("file:1");
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["右に分割", "下に分割", "別ウィンドウで開く", "", "パスのコピー", "相対パスをコピー"]);
    expect(await count('.menu[role="menu"] > [role="separator"]')).toBe(1);
    expect(await count('.menu[role="menu"] button svg')).toBe(5);
    expect(await count('.menu[role="menu"] .pdot')).toBe(0);
    // The split to the right is a square cut by a vertical line, the one below by a horizontal line.
    const [right, below] = await browser.execute(() => [...document.querySelectorAll('.menu[role="menu"] button')].slice(0, 2).map((b) => b.querySelector("path")!.getAttribute("d")));
    expect([right, below]).toEqual(["M12 4v16", "M3 12h18"]);
    await pickItem("パスのコピー");
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the path was never copied" });
    await expect($(".toast")).toHaveText(expect.stringContaining("パスをコピーしました"));
    await expect($(".menu")).not.toExist();
    await rightClickTab("file:1");
    await pickItem("相対パスをコピー");
    await browser.waitUntil(async () => (await copiedTexts()).length === 2, { timeoutMsg: "the relative path was never copied" });
    await expect($(".toast")).toHaveText(expect.stringContaining("相対パスをコピーしました"));
    expect(await copiedTexts()).toEqual(["/work/example-app/a.rs", "a.rs"]);
  });

  it("has the window and the two copies, with a line before the copies, on the tab of a file that is alone in its pane, and the window alone on the Claude tab that is alone in its pane (A-17, A-46)", async () => {
    await openFiles();
    await openA();
    await stubClipboard();
    await mock("orca_panes", layout({ kind: "split", direction: "row", children: [pane("p1", [claude]), pane("p2", ["file:1"])], sizes: [0.5, 0.5] }, "p2"));
    await tabOf(claude).$(".orca-tab-btn").click();
    await waitForCount(".orca-pane", 2);
    await rightClickTab("file:1");
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["別ウィンドウで開く", "", "パスのコピー", "相対パスをコピー"]);
    expect(await count('.menu[role="menu"] button svg')).toBe(3);
    await pickItem("相対パスをコピー");
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the relative path was never copied" });
    expect(await copiedTexts()).toEqual(["a.rs"]);
    await rightClickTab(claude);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["別ウィンドウで開く"]);
  });

  it("draws the message of the selected session tab under the strip, and nothing while a file tab is selected (A-57, #2005)", async () => {
    await openFiles();
    await expect($(".orca-pane-title")).toHaveText("Write the docs");
    await openA();
    await browser.waitUntil(async () => (await $(".orca-pane-title").getText()) === "", { timeoutMsg: "the message stayed under a file tab" });
    await tabOf(claude).$(".orca-tab-btn").click();
    await expect($(".orca-pane-title")).toHaveText("Write the docs");
  });

  it("opens a file that is open already by selecting its tab, and reads it again as it comes back into the pane: the text of the disk takes the place of the one held", async () => {
    await openFiles();
    await openA();
    await tabOf(claude).$(".orca-tab-btn").click();
    await expect($(CONTENT)).not.toBeExisting();
    // The file changed on the disk while its tab was not shown.
    const read = await mock("orca_file_read", text("fn main() {}\n// outside\n", "sig-2"));
    await doublePress("a.rs");
    await expect(selectedTab().$(".orca-tab-title")).toHaveText("a.rs");
    expect(await count(".orca-tabs [data-file]")).toBe(1);
    await waitForText("fn main() {}\n// outside\n");
    expect((await callsOf(read))[0]).toEqual({ path: "/work/example-app", relative: "a.rs", environment: null });
    expect(await dirtyMarks()).toBe(0);
  });

  it("keeps the typing of a file when another tab is shown and the file again", async () => {
    await openFiles({ editor_settings: { autosaveMs: 3000 } });
    await openA();
    await type("// more\n");
    await tabOf(claude).$(".orca-tab-btn").click();
    await tabOf("file:1").$(".orca-tab-btn").click();
    await waitForText("fn main() {}\n// more\n");
    expect(await callsOf("orca_file_read")).toHaveLength(1);
  });

  it("shows the message of a file that cannot be read on a card, with no editor", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_file_read", rejects("バイナリのファイルは開けません"));
    await doublePress("a.rs");
    await waitForCard("バイナリのファイルは開けません");
    expect(await count(CARDS)).toBe(1);
    await expect($(CONTENT)).not.toBeDisplayed();
    expect(await dirtyMarks()).toBe(0);
  });

  // A-18: an image file is shown as a picture, read by Rust (`orca_file_image`, a `data:` URI), and never as text.
  describe("an image file", () => {
    const svg = (width: number, height: number) => `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#2a7"/></svg>`)}`;
    const withImages = () =>
      openFiles({
        orca_files_list: dirOf("", [
          ["logo.png", false],
          ["PHOTO.JPG", false],
          ["data.bin", false],
        ]),
        orca_files_ignored: [],
      });
    // The picture waits for the img to load; then its natural width and the width it is drawn at, and the width the pane gives it.
    const picture = async () => {
      await browser.waitUntil(() => browser.execute(() => (document.querySelector<HTMLImageElement>(".orca-edit-picture img")?.naturalWidth ?? 0) > 0), { timeoutMsg: "the picture never loaded" });
      return browser.execute(() => {
        const img = document.querySelector<HTMLImageElement>(".orca-edit-picture img")!;
        const box = document.querySelector<HTMLElement>(".orca-edit-picture")!;
        const style = getComputedStyle(box);
        return { natural: img.naturalWidth, shown: Math.round(img.getBoundingClientRect().width), room: Math.round(box.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)) };
      });
    };

    it("draws a picture wider than the pane at the width of the pane", async () => {
      await withImages();
      await mock("orca_file_read", text("never read"));
      await mock("orca_file_image", svg(4000, 20));
      await waitForCount("#orca-files-tree .orca-file", 3);
      await doublePress("logo.png");
      await expect($(".orca-edit-picture img")).toBeDisplayed();
      await expect($(".orca-edit-body")).not.toBeDisplayed();
      await expect($(CONTENT)).not.toBeDisplayed();
      const drawn = await picture();
      expect(drawn.natural).toBe(4000);
      expect(drawn.shown).toBe(drawn.room);
      expect(drawn.shown).toBeLessThan(4000);
      expect(await callsOf("orca_file_image")).toEqual([{ path: "/work/example-app", relative: "logo.png", environment: null }]);
      expect(await callsOf("orca_file_read")).toEqual([]);
      expect(await dirtyMarks()).toBe(0);
    });

    it("keeps a small picture at its own size, and takes the extension in any case", async () => {
      await withImages();
      await mock("orca_file_image", svg(20, 20));
      await waitForCount("#orca-files-tree .orca-file", 3);
      await doublePress("PHOTO.JPG");
      const drawn = await picture();
      expect(drawn.natural).toBe(20);
      expect(drawn.shown).toBe(20);
      expect(await callsOf("orca_file_image")).toEqual([{ path: "/work/example-app", relative: "PHOTO.JPG", environment: null }]);
    });

    it("shows the message of an image that cannot be read on a card, with no picture", async () => {
      await withImages();
      await mock("orca_file_image", rejects("画像が大きすぎます（4096 KiB。3072 KiB までに縮められませんでした）"));
      await waitForCount("#orca-files-tree .orca-file", 3);
      await doublePress("logo.png");
      await waitForCard("画像が大きすぎます（4096 KiB。3072 KiB までに縮められませんでした）");
    expect(await count(CARDS)).toBe(1);
      await expect($(".orca-edit-picture")).not.toBeDisplayed();
      await expect($(CONTENT)).not.toBeDisplayed();
    });

    it("leaves a binary file that is no image to the text read, which refuses it", async () => {
      await withImages();
      await mock("orca_file_image", svg(20, 20));
      await mock("orca_file_read", rejects("バイナリのファイルは開けません"));
      await waitForCount("#orca-files-tree .orca-file", 3);
      await doublePress("data.bin");
      await waitForCard("バイナリのファイルは開けません");
    expect(await count(CARDS)).toBe(1);
      await expect($(".orca-edit-picture")).not.toBeDisplayed();
      expect(await callsOf("orca_file_image")).toEqual([]);
      expect(await callsOf("orca_file_read")).toEqual([{ path: "/work/example-app", relative: "data.bin", environment: null }]);
    });
  });

  it("saves by itself once the typing has stopped: waiting, saving, saved, and the mark of the tab goes", async () => {
    await openFiles({ editor_settings: { autosaveMs: 500 } });
    await openA();
    await expect(stateText()).toHaveText("");
    const write = await mock("orca_file_write", holds);
    await type("// x\n");
    expect(await dirtyMarks()).toBe(1);
    await expect(stateText()).toHaveText("保存待ち");
    expect(await callsOf(write)).toEqual([]);
    expect(await waitForCalls(write)).toEqual([{ path: "/work/example-app", relative: "a.rs", content: "fn main() {}\n// x\n", crlf: false, signature: "sig-1", environment: null }]);
    await expect(stateText()).toHaveText("保存中");
    expect(await dirtyMarks()).toBe(1);
    await release(write, saved("sig-2"));
    await expect(stateText()).toHaveText("保存しました");
    await browser.waitUntil(async () => (await dirtyMarks()) === 0, { timeoutMsg: "the mark of the tab stayed" });
  });

  it("saves the typing that waits for its timer when the page is hidden for good", async () => {
    await openFiles({ editor_settings: { autosaveMs: 3000 } });
    await openA();
    const write = await mock("orca_file_write", saved("sig-2"));
    await type("// x\n");
    await expect(stateText()).toHaveText("保存待ち");
    expect(await callsOf(write)).toEqual([]);
    await browser.execute((once) => {
      if (!window.__e2e_once__(once)) return;
      window.dispatchEvent(new Event("pagehide"));
    }, onceId());
    expect(await waitForCalls(write)).toEqual([{ path: "/work/example-app", relative: "a.rs", content: "fn main() {}\n// x\n", crlf: false, signature: "sig-1", environment: null }]);
    await expect(stateText()).toHaveText("保存しました");
  });

  it("restarts the wait with each key, and saves the whole text once", async () => {
    await openFiles({ editor_settings: { autosaveMs: 400 } });
    await openA();
    const write = await mock("orca_file_write", saved("sig-2"));
    await type("1");
    await browser.pause(200);
    await type("2");
    await browser.pause(200);
    await type("3");
    expect(await callsOf(write)).toEqual([]);
    const calls = await waitForCalls(write);
    expect((calls[0] as { content: string }).content).toBe("fn main() {}\n123");
    await browser.pause(500);
    expect(await callsOf(write)).toHaveLength(1);
  });

  it("sends the signature of the last save with the next one", async () => {
    await openFiles();
    await openA();
    const write = await mock("orca_file_write", saved("sig-2"));
    await type("a");
    await waitForCalls(write);
    await expect(stateText()).toHaveText("保存しました");
    await mock("orca_file_write", saved("sig-3"));
    await type("b");
    const calls = await waitForCalls("orca_file_write");
    expect(calls).toEqual([{ path: "/work/example-app", relative: "a.rs", content: "fn main() {}\nab", crlf: false, signature: "sig-2", environment: null }]);
  });

  it("sends what was typed while a save was on its way as the next save, once the first is done", async () => {
    await openFiles();
    await openA();
    const write = await mock("orca_file_write", holds);
    await type("a");
    await waitForCalls(write);
    await type("b");
    await release(write, saved("sig-2"));
    await expect(stateText()).not.toHaveText("保存しました");
    await mock("orca_file_write", saved("sig-3"));
    const calls = await waitForCalls("orca_file_write");
    expect(calls).toEqual([{ path: "/work/example-app", relative: "a.rs", content: "fn main() {}\nab", crlf: false, signature: "sig-2", environment: null }]);
    await expect(stateText()).toHaveText("保存しました");
    await browser.waitUntil(async () => (await dirtyMarks()) === 0, { timeoutMsg: "the mark of the tab stayed" });
  });

  it("does not save a file that the disk changed, says so in the heading, keeps the mark, and does not try again", async () => {
    await openFiles();
    await openA();
    const write = await mock("orca_file_write", { state: "changed", signature: "sig-1" } satisfies OrcaSaved);
    await type("a");
    await waitForCalls(write);
    await expect(stateText()).toHaveText("ディスクのファイルが変わっています");
    expect(await dirtyMarks()).toBe(1);
    await type("b");
    await browser.pause(600);
    expect(await callsOf(write)).toHaveLength(1);
    await waitForText("fn main() {}\nab");
    await expect($(CARDS)).not.toExist();
  });

  it("says when the file is gone or is no longer text", async () => {
    await openFiles();
    await openA();
    await mock("orca_file_write", { state: "missing", signature: "sig-1" } satisfies OrcaSaved);
    await type("a");
    await expect(stateText()).toHaveText("ファイルが見つかりません");
    await tabOf(claude).$(".orca-tab-btn").click();
    await mock("orca_file_read", text("x\n", "sig-x"));
    await mock("orca_files_list", dirOf("", [["a.rs", false], ["c.rs", false]]));
    await focusBack();
    await waitForCount("#orca-files-tree .orca-file", 2);
    await doublePress("c.rs");
    await mock("orca_file_write", { state: "not-utf8", signature: "sig-x" } satisfies OrcaSaved);
    await type("b");
    await expect(stateText()).toHaveText("ディスクのファイルが UTF-8 ではなくなっています");
  });

  it("shows the message of a save that failed, and saves again with the next typing", async () => {
    await openFiles();
    await openA();
    await mock("orca_file_write", rejects("Orca に接続できません"));
    await type("a");
    await expect($(CARD)).toHaveText("Orca に接続できません");
    await expect(stateText()).toHaveText("保存できません");
    expect(await dirtyMarks()).toBe(1);
    const again = await mock("orca_file_write", saved("sig-2"));
    await type("b");
    expect(await waitForCalls(again)).toEqual([{ path: "/work/example-app", relative: "a.rs", content: "fn main() {}\nab", crlf: false, signature: "sig-1", environment: null }]);
    await expect(stateText()).toHaveText("保存しました");
  });

  it("saves the typing of a file when its tab is closed, then closes it", async () => {
    await openFiles({ editor_settings: { autosaveMs: 3000 } });
    await openA();
    const write = await mock("orca_file_write", saved("sig-2"));
    await type("a");
    await tabOf("file:1").$(".orca-tab-close").click();
    expect(await waitForCalls(write)).toEqual([{ path: "/work/example-app", relative: "a.rs", content: "fn main() {}\na", crlf: false, signature: "sig-1", environment: null }]);
    await expect(tabOf("file:1")).not.toBeExisting();
    expect(await tabTitles()).toEqual(["Write the docs"]);
    await expect(row("a.rs")).toHaveAttribute("data-open", "false");
    await expect($(".orca-term")).toBeDisplayed();
  });

  it("closes a file with nothing to save without a save", async () => {
    await openFiles();
    await openA();
    const write = await mock("orca_file_write", saved("sig-2"));
    await tabOf("file:1").$(".orca-tab-close").click();
    await expect(tabOf("file:1")).not.toBeExisting();
    expect(await callsOf(write)).toEqual([]);
  });

  it("keeps the tab of a file whose save failed, and closes one whose save was refused", async () => {
    await openFiles({ editor_settings: { autosaveMs: 3000 } });
    await openA();
    await mock("orca_file_write", rejects("Orca に接続できません"));
    await type("a");
    await tabOf("file:1").$(".orca-tab-close").click();
    await expect($(CARD)).toHaveText("Orca に接続できません");
    await expect(tabOf("file:1")).toBeExisting();
    expect(await dirtyMarks()).toBe(1);
    await mock("orca_file_write", { state: "changed", signature: "sig-1" } satisfies OrcaSaved);
    await tabOf("file:1").$(".orca-tab-close").click();
    await expect(tabOf("file:1")).not.toBeExisting();
  });

  it("opens a second file as a second tab, each with its own text", async () => {
    await openFiles({ orca_files_list: dirOf("", [["a.rs", false], ["b.rs", false]]) });
    await openA("fn main() {}\n", "sig-1", 2);
    await mock("orca_file_read", text("pub fn b() {}\n", "sig-b"));
    await doublePress("b.rs");
    await waitForText("pub fn b() {}\n");
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs", "b.rs"]);
    // a.rs comes back into the pane and is read again: the disk still holds the text that was read, so it stays.
    const again = await mock("orca_file_read", text("fn main() {}\n", "sig-1"));
    await tabOf("file:1").$(".orca-tab-btn").click();
    await waitForText("fn main() {}\n");
    expect((await waitForCalls(again))[0]).toEqual({ path: "/work/example-app", relative: "a.rs", environment: null });
  });


  // Whether the last item of the open menu is 「削除」 and is drawn in the danger color (the variable --danger), unlike the item before it.
  const deleteItemIsRed = () =>
    browser.execute(() => {
      const items = [...document.querySelectorAll<HTMLElement>('.menu[role="menu"] button')];
      const last = items[items.length - 1];
      const danger = getComputedStyle(document.documentElement).getPropertyValue("--danger").trim();
      const probe = document.createElement("span");
      probe.style.color = danger;
      document.body.append(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      return last.textContent === "削除" && danger !== "" && getComputedStyle(last).color === expected && getComputedStyle(items[items.length - 2]).color !== expected;
    });

  it("opens a menu of the two copies, the download, the diff, the move and the delete on the right button of a file, and writes the path and the path from the worktree", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await stubClipboard();
    expect(await rightClickRow("a.rs")).toBe(true);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "移動・名前の変更", "削除"]);
    expect(await count('.menu[role="menu"] button svg')).toBe(5);
    expect(await count('.menu[role="menu"] .pdot')).toBe(0);
    // One line, before the move and the delete, which is last and in red.
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "", "移動・名前の変更", "削除"]);
    expect(await count('.menu[role="menu"] > [role="separator"]')).toBe(1);
    expect(await deleteItemIsRed()).toBe(true);
    await pickItem("パスのコピー");
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the path was never copied" });
    await expect($(".toast")).toHaveText(expect.stringContaining("パスをコピーしました"));
    await expect($(".menu")).not.toExist();
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("相対パスをコピー");
    await browser.waitUntil(async () => (await copiedTexts()).length === 2, { timeoutMsg: "the relative path was never copied" });
    expect(await copiedTexts()).toEqual(["/work/example-app/a.rs", "a.rs"]);
  });

  it("opens the same menu on a folder, and on a file in an open folder with its path from the worktree", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
    await stubClipboard();
    expect(await rightClickRow("src")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["新規ファイル", "新規フォルダー", "パスのコピー", "相対パスをコピー", "移動・名前の変更", "削除"]);
    expect(await count('.menu[role="menu"] button svg')).toBe(6);
    expect(await count('.menu[role="menu"] .pdot')).toBe(0);
    // One line between the two items that make something and the two copies, and one before the move and the delete.
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["新規ファイル", "新規フォルダー", "", "パスのコピー", "相対パスをコピー", "", "移動・名前の変更", "削除"]);
    expect(await count('.menu[role="menu"] > [role="separator"]')).toBe(2);
    expect(await deleteItemIsRed()).toBe(true);
    await pickItem("パスのコピー");
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the path was never copied" });
    expect(await rightClickRow("src/main.rs")).toBe(true);
    await pickItem("相対パスをコピー");
    await browser.waitUntil(async () => (await copiedTexts()).length === 2, { timeoutMsg: "the relative path was never copied" });
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    expect(await rightClickRow("src/main.rs")).toBe(true);
    await pickItem("パスのコピー");
    await browser.waitUntil(async () => (await copiedTexts()).length === 3, { timeoutMsg: "the path was never copied" });
    expect(await copiedTexts()).toEqual(["/work/example-app/src", "src/main.rs", "/work/example-app/src/main.rs"]);
  });

  // A-18: a new file or folder. The menu of a folder (and of the empty part of the tree, for the root) asks for a name in a field that is the first row of the folder; Rust checks the name and makes it.
  const treeOrder = () =>
    browser.execute(() => [...document.querySelectorAll("#orca-files-tree > *")].map((e) => (e.classList.contains("orca-file-new") ? "[field]" : ((e as HTMLElement).dataset.path ?? e.className))));
  const fieldFocused = () => browser.execute(() => document.activeElement?.classList.contains("orca-file-input") === true);
  // The field loses the keys inside the window. The window of an E2E run is never the front one, so the document is made to say it has the focus (a loss of the keys without it is the window going to the back, which commits nothing).
  const blurField = () =>
    browser.execute(() => {
      document.hasFocus = () => true;
      (document.activeElement as HTMLElement).blur();
    });
  // The right button on the empty part of the tree, at 20px from its left and half way down (below its four rows, and clear of the window's bottom, which would move the menu), as the page gets it.
  const rightClickEmpty = () =>
    browser.execute(
      (once) => {
        if (!window.__e2e_once__(once)) return null;
        const tree = document.getElementById("orca-files-tree")!;
        const r = tree.getBoundingClientRect();
        const [x, y] = [r.left + 20, r.top + r.height / 2];
        const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y });
        tree.dispatchEvent(event);
        return { prevented: event.defaultPrevented, x, y };
      },
      onceId(),
    );
  // The folder src opened for a new file: the menu, the read of src, and the field as the first row in it.
  async function askNameInSrc(item = "新規ファイル") {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const list = await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    expect(await rightClickRow("src")).toBe(true);
    await pickItem(item);
    await waitForCalls(list);
    await waitForCount("#orca-files-tree .orca-file", 6);
    return list;
  }

  it("opens the folder with a field for the name as its first row, with the keys in it, when a new file is chosen from the menu of a folder", async () => {
    const list = await askNameInSrc();
    expect(await callsOf(list)).toEqual([{ path: "/work/example-app", dir: "src", ignored: false, environment: null }]);
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    expect(await treeOrder()).toEqual(["src", "[field]", "src/lib", "src/main.rs", "target", "a.rs", "b.log"]);
    expect(await fieldFocused()).toBe(true);
    await expect($(".orca-file-input")).toHaveAttribute("aria-label", "新しいファイルの名前");
    expect(await browser.execute(() => document.querySelector<HTMLElement>(".orca-file-new")!.style.getPropertyValue("--depth"))).toBe("1");
    expect(await count(".orca-file-new .orca-file-ic svg")).toBe(1);
    expect(await count(".orca-file-new input[placeholder]")).toBe(0);
    await expect($(".menu")).not.toExist();
  });

  it("makes the file the name is typed for on Enter, with the folder and the trimmed name, reads the folder again and opens the file in the editor", async () => {
    await askNameInSrc();
    const [create, list, read] = await mocks({
      orca_file_create: "src/new.rs",
      orca_files_list: dirOf("src", [["lib", true], ["main.rs", false], ["new.rs", false]]),
      orca_file_read: text("fn new() {}\n", "sig-n"),
    });
    await browser.keys(" new.rs ");
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", dir: "src", name: "new.rs", folder: false, environment: null }]);
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "src", ignored: false, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 7);
    expect(await treeOrder()).toEqual(["src", "src/lib", "src/main.rs", "src/new.rs", "target", "a.rs", "b.log"]);
    expect(await waitForCalls(read)).toEqual([{ path: "/work/example-app", relative: "src/new.rs", environment: null }]);
    await waitForText("fn new() {}\n");
    await expect($(CARDS)).not.toExist();
  });

  it("makes a folder for the name typed after the new folder item, reads the folder again and opens nothing", async () => {
    await askNameInSrc("新規フォルダー");
    await expect($(".orca-file-input")).toHaveAttribute("aria-label", "新しいフォルダーの名前");
    const [create, list, read] = await mocks({
      orca_file_create: "src/gen",
      orca_files_list: dirOf("src", [["gen", true], ["lib", true], ["main.rs", false]]),
      orca_file_read: text("x"),
    });
    await browser.keys("gen");
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", dir: "src", name: "gen", folder: true, environment: null }]);
    await waitForCalls(list);
    await waitForCount("#orca-files-tree .orca-file", 7);
    expect(await treeOrder()).toEqual(["src", "src/gen", "src/lib", "src/main.rs", "target", "a.rs", "b.log"]);
    await settle();
    expect(await callsOf(read)).toEqual([]);
    await expect($(CONTENT)).not.toExist();
  });

  it("cancels on Escape and on a blank name, and calls nothing", async () => {
    await askNameInSrc();
    const create = await mock("orca_file_create", "src/x");
    await browser.keys("abc");
    await browser.keys("Escape");
    await waitForCount(".orca-file-new", 0);
    expect(await treeOrder()).toEqual(["src", "src/lib", "src/main.rs", "target", "a.rs", "b.log"]);
    expect(await rightClickRow("src")).toBe(true);
    await pickItem("新規ファイル");
    await waitForCount(".orca-file-new", 1);
    await browser.keys("   ");
    await browser.keys("Enter");
    await waitForCount(".orca-file-new", 0);
    await settle();
    expect(await callsOf(create)).toEqual([]);
    await expect($(CARDS)).not.toExist();
  });

  it("makes the file when the field loses the keys after a name was typed, and cancels when it loses them with none typed", async () => {
    await askNameInSrc();
    const [create] = await mocks({ orca_file_create: "src/b.rs", orca_file_read: text("b"), orca_files_list: dirOf("src", [["b.rs", false]]) });
    await browser.keys("b.rs");
    await blurField();
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", dir: "src", name: "b.rs", folder: false, environment: null }]);
    await waitForCount(".orca-file-new", 0);
    expect(await rightClickRow("src")).toBe(true);
    await pickItem("新規フォルダー");
    await waitForCount(".orca-file-new", 1);
    expect(await fieldFocused()).toBe(true);
    await blurField();
    await waitForCount(".orca-file-new", 0);
    await settle();
    expect(await callsOf(create)).toHaveLength(1);
  });

  it("says the name is taken when Orca refuses it, makes nothing and takes the field away", async () => {
    await askNameInSrc();
    const create = await mock("orca_file_create", rejects("同じ名前があります"));
    const list = await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await browser.keys("main.rs");
    await browser.keys("Enter");
    await waitForCalls(create);
    await expect($(CARD)).toHaveText("同じ名前があります");
    await waitForCount(".orca-file-new", 0);
    expect(await treeOrder()).toEqual(["src", "src/lib", "src/main.rs", "target", "a.rs", "b.log"]);
    await settle();
    expect(await callsOf(list)).toEqual([]);
    await expect($(CONTENT)).not.toExist();
  });

  it("opens a menu of the new file and the new folder at the pointer on the right button on the empty part of the tree, and asks for the name at the root", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const click = await rightClickEmpty();
    expect(click?.prevented).toBe(true);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["新規ファイル", "新規フォルダー"]);
    expect(await count('.menu[role="menu"] [role="separator"]')).toBe(0);
    expect(await count('.menu[role="menu"] button svg')).toBe(2);
    const at = await browser.execute(() => {
      const r = document.querySelector(".menu")!.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top) };
    });
    expect(at).toEqual({ left: Math.round(click!.x), top: Math.round(click!.y) });
    await pickItem("新規ファイル");
    await waitForCount(".orca-file-new", 1);
    expect(await treeOrder()).toEqual(["[field]", "src", "target", "a.rs", "b.log"]);
    expect(await browser.execute(() => document.querySelector<HTMLElement>(".orca-file-new")!.style.getPropertyValue("--depth"))).toBe("0");
    expect(await fieldFocused()).toBe(true);
    const [create, list] = await mocks({
      orca_file_create: "top.txt",
      orca_files_list: dirOf("", [["src", true], ["top.txt", false]]),
      orca_file_read: text("t"),
    });
    await browser.keys("top.txt");
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", dir: "", name: "top.txt", folder: false, environment: null }]);
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 2);
  });

  it("makes a folder at the root from the menu of the empty part, and does not open that menu on a row", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    expect(await rightClickRow("a.rs")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "移動・名前の変更", "削除"]);
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    await rightClickEmpty();
    await pickItem("新規フォルダー");
    await waitForCount(".orca-file-new", 1);
    await expect($(".orca-file-input")).toHaveAttribute("aria-label", "新しいフォルダーの名前");
    const create = await mock("orca_file_create", "docs");
    await mock("orca_files_list", dirOf("", [["docs", true], ["src", true]]));
    await browser.keys("docs");
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", dir: "", name: "docs", folder: true, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 2);
  });

  // A-18: the delete. 「削除」 asks first in a popup of the app, and only its red button deletes, for good.
  const confirmButtons = () => textsOf('.pop[role="alertdialog"] button');
  async function askDelete(path: string) {
    expect(await rightClickRow(path)).toBe(true);
    await pickItem("削除");
    await expect($('.pop[role="alertdialog"]')).toBeDisplayed();
  }
  const pressDelete = () => $('.pop[role="alertdialog"] .text-btn.danger').click();
  // What `orca_files_delete` answers: the entries that are gone ([path, is a folder]), and the message of the one that failed.
  const answered = (gone: [string, boolean][], error: string | null = null): OrcaDeleted => ({ deleted: gone.map(([relative, folder]) => ({ relative, folder })), error });
  const entry = (relative: string, folder = false) => ({ relative, folder });

  it("asks before deleting a file, with its name, a red 「削除」 and 「キャンセル」 that has the keys, and calls nothing until 「削除」 is pressed", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const del = await mock("orca_files_delete", answered([]));
    await askDelete("a.rs");
    await expect($(".menu")).not.toExist();
    await expect($('.pop[role="alertdialog"] p')).toHaveText("a.rs を完全に削除します。元に戻せません。");
    expect(await confirmButtons()).toEqual(["削除", "キャンセル"]);
    expect(await browser.execute(() => document.activeElement?.textContent)).toBe("キャンセル");
    await settle();
    expect(await callsOf(del)).toEqual([]);
  });

  it("calls nothing on 「キャンセル」, on Escape and on a press elsewhere", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const del = await mock("orca_files_delete", answered([]));
    await askDelete("a.rs");
    await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await askDelete("a.rs");
    await browser.keys("Escape");
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await askDelete("b.log");
    // WebDriver's element click sends no pointerdown, which is what closes the popup: the page's own press elsewhere.
    await browser.execute(
      (once) => {
        if (!window.__e2e_once__(once)) return;
        document.getElementById("orca-files-bar")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 5, isPrimary: true }));
      },
      onceId(),
    );
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await settle();
    expect(await callsOf(del)).toEqual([]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
  });

  it("deletes a file for good on 「削除」 with the worktree, the path and no recursion, reads its folder again, closes its tab and says nothing", async () => {
    await openFiles();
    await openA();
    await expect($(CONTENT)).toBeDisplayed();
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
    const [del, list, write] = await mocks({
      orca_files_delete: answered([["a.rs", false]]),
      orca_files_list: dirOf("", [["src", true], ["target", true], ["b.log", false]]),
      orca_file_write: saved("sig-2"),
    });
    await askDelete("a.rs");
    await pressDelete();
    expect(await waitForCalls(del)).toEqual([{ path: "/work/example-app", entries: [entry("a.rs")], environment: null }]);
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 3);
    expect(await names()).toEqual(["src", "target", "b.log"]);
    await expect($(CONTENT)).not.toExist();
    expect(await tabTitles()).toEqual(["Write the docs"]);
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await expect($(CARDS)).not.toExist();
    expect(await callsOf(write)).toEqual([]);
  });

  it("deletes a folder with everything in it (recursive), closes the tabs of the files under it only, and drops what was read of it", async () => {
    await openFiles();
    await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
    await mock("orca_file_read", text("fn main() {}\n", "sig-m"));
    await doublePress("src/main.rs");
    await waitForText("fn main() {}\n");
    await mock("orca_file_read", text("a", "sig-a"));
    await doublePress("a.rs");
    await browser.waitUntil(async () => (await tabTitles()).length === 3, { timeoutMsg: "the second file never opened" });
    expect(await tabTitles()).toEqual(["Write the docs", "main.rs", "a.rs"]);
    const del = await mock("orca_files_delete", answered([["src", true]]));
    const list = await mock("orca_files_list", dirOf("", [["target", true], ["a.rs", false], ["b.log", false]]));
    await askDelete("src");
    await expect($('.pop[role="alertdialog"] p')).toHaveText("src を完全に削除します。元に戻せません。");
    await pressDelete();
    expect(await waitForCalls(del)).toEqual([{ path: "/work/example-app", entries: [entry("src", true)], environment: null }]);
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 3);
    expect(await names()).toEqual(["target", "a.rs", "b.log"]);
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
    await expect($(CARDS)).not.toExist();
  });

  it("shows the message of a failed delete and changes nothing: the tree and the tab stay", async () => {
    await openFiles();
    await openA();
    const del = await mock("orca_files_delete", answered([], "Orca がエラーを返しました（forbidden）"));
    const list = await mock("orca_files_list", dirOf("", []));
    await askDelete("a.rs");
    await pressDelete();
    await waitForCalls(del);
    await expect($(CARD)).toHaveText("Orca がエラーを返しました（forbidden）");
    await settle();
    expect(await callsOf(list)).toEqual([]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
  });

  // A-44: the git writes of the right button. Rust runs them (unit tests); here the screen is checked: the items on a row that differs from HEAD, the commands and their arguments, the confirmation of putting back, and the read again.
  const menuButtons = () => textsOf('.menu[role="menu"] button');
  const markedRoot = () => [change("src", "changed"), change("target", "new"), change("a.rs", "changed"), change("b.log", "new")];
  const git = (extra: Record<string, unknown> = {}) => openFiles({ orca_files_changes: markedRoot(), ...extra });
  const rootArgs = (paths: string[], environment: string | null = null) => ({ path: "/work/example-app", paths, environment });
  const pressedOnce = (label: string) => $(`.pop[role="alertdialog"] .text-btn${label === "元に戻す" ? ".danger" : ":not(.danger)"}`).click();

  it("adds 「ステージ」, 「ステージ解除」 and a red 「変更を元に戻す」 after a line to the menu of a file and of a folder that differ from HEAD (A-44)", async () => {
    await git();
    await waitForCount(".orca-file[data-change]", 4);
    expect(await rightClickRow("a.rs")).toBe(true);
    expect(await menuButtons()).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "ステージ", "ステージ解除", "変更を元に戻す", "移動・名前の変更", "削除"]);
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "", "ステージ", "ステージ解除", "変更を元に戻す", "", "移動・名前の変更", "削除"]);
    expect(await count('.menu[role="menu"] button svg')).toBe(8);
    expect(await count('.menu[role="menu"] button.danger')).toBe(2);
    expect(await textsOf('.menu[role="menu"] button.danger')).toEqual(["変更を元に戻す", "削除"]);
    expect(await deleteItemIsRed()).toBe(true);
    await browser.keys("Escape");
    expect(await rightClickRow("src")).toBe(true);
    expect(await menuButtons()).toEqual(["新規ファイル", "新規フォルダー", "パスのコピー", "相対パスをコピー", "ステージ", "ステージ解除", "変更を元に戻す", "移動・名前の変更", "削除"]);
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["新規ファイル", "新規フォルダー", "", "パスのコピー", "相対パスをコピー", "", "ステージ", "ステージ解除", "変更を元に戻す", "", "移動・名前の変更", "削除"]);
    expect(await count('.menu[role="menu"] button svg')).toBe(9);
    expect(await deleteItemIsRed()).toBe(true);
  });

  it("keeps the menu as it was on a row that does not differ from HEAD, and while git has not answered (A-44)", async () => {
    await openFiles({ orca_files_changes: [change("a.rs", "changed")] });
    await waitForCount(".orca-file[data-change]", 1);
    expect(await rightClickRow("b.log")).toBe(true);
    expect(await menuButtons()).toEqual(["パスのコピー", "相対パスをコピー", "差分を表示", "移動・名前の変更", "削除"]);
    await browser.keys("Escape");
    expect(await rightClickRow("target")).toBe(true);
    expect(await menuButtons()).toEqual(["新規ファイル", "新規フォルダー", "パスのコピー", "相対パスをコピー", "移動・名前の変更", "削除"]);
  });

  it("keeps several selected rows to the 「n 件を削除」 alone, whatever they differ in (A-44)", async () => {
    await git();
    await waitForCount(".orca-file[data-change]", 4);
    await row("a.rs").click();
    await press("b.log", { metaKey: true });
    expect(await rightClickRow("b.log")).toBe(true);
    expect(await menuButtons()).toEqual(["2 件を削除"]);
  });

  it("stages a file on 「ステージ」 with no question, and reads the files and their marks again (A-44)", async () => {
    await git();
    await waitForCount(".orca-file[data-change]", 4);
    const [stage, list, marks] = await mocks({
      orca_files_stage: null,
      orca_files_list: root(),
      orca_files_changes: [change("src", "changed"), change("target", "new"), change("b.log", "new")],
    });
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("ステージ");
    await expect($(".menu")).not.toExist();
    expect(await waitForCalls(stage)).toEqual([rootArgs(["a.rs"])]);
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    expect(await waitForCalls(marks)).toEqual([rootArgs(["src", "target", "a.rs", "b.log"])]);
    await waitForCount(".orca-file[data-change]", 3);
    expect((await gitLook("a.rs")).change).toBeNull();
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await expect($(CARDS)).not.toExist();
  });

  it("unstages a folder on 「ステージ解除」 with its path, calls neither of the other two, and reads again (A-44)", async () => {
    await git();
    await waitForCount(".orca-file[data-change]", 4);
    const [unstage, stage, revert, list] = await mocks({
      orca_files_unstage: null,
      orca_files_stage: null,
      orca_files_revert: null,
      orca_files_list: root(),
    });
    expect(await rightClickRow("src")).toBe(true);
    await pickItem("ステージ解除");
    expect(await waitForCalls(unstage)).toEqual([rootArgs(["src"])]);
    await waitForCalls(list);
    await settle();
    expect(await callsOf(stage)).toEqual([]);
    expect(await callsOf(revert)).toEqual([]);
    await expect($('.pop[role="alertdialog"]')).not.toExist();
  });

  it("sends the path from the worktree of a file in an open folder, and the name of a saved environment (A-44)", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio), { orca_terminal_read: ["$"], orca_files_list: root(), orca_files_ignored: rootIgnored, orca_files_changes: [change("src", "changed")] });
    await selectProject("example-app");
    await filesToggle().click();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["main.rs", false]]));
    await mock("orca_files_changes", [change("src", "changed"), change("src/main.rs", "changed")]);
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 5);
    await waitForCount(".orca-file[data-change]", 2);
    const stage = await mock("orca_files_stage", null);
    expect(await rightClickRow("src/main.rs")).toBe(true);
    await pickItem("ステージ");
    expect(await waitForCalls(stage)).toEqual([rootArgs(["src/main.rs"], "Studio")]);
  });

  it("asks before putting back, with the words of what is lost, 「キャンセル」 that has the keys, and calls nothing until 「元に戻す」 is pressed (A-44)", async () => {
    await git();
    await waitForCount(".orca-file[data-change]", 4);
    const revert = await mock("orca_files_revert", null);
    const asked = async (path: string, words: string) => {
      expect(await rightClickRow(path)).toBe(true);
      await pickItem("変更を元に戻す");
      await expect($(".menu")).not.toExist();
      await expect($('.pop[role="alertdialog"]')).toBeDisplayed();
      await expect($('.pop[role="alertdialog"] p')).toHaveText(words);
      expect(await textsOf('.pop[role="alertdialog"] button')).toEqual(["元に戻す", "キャンセル"]);
      expect(await browser.execute(() => document.activeElement?.textContent)).toBe("キャンセル");
      expect(await textsOf('.pop[role="alertdialog"] h3')).toEqual(["変更を元に戻しますか？"]);
    };
    // A file that is changed is put back, a new one is deleted, and the words of a folder say that it may hold new files unless all of them are.
    await asked("a.rs", "a.rs の変更を捨てて、HEAD の状態に戻します。元に戻せません。");
    await pressedOnce("キャンセル");
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await asked("b.log", "b.log は新しいファイルです。元に戻すと完全に削除します。元に戻せません。");
    await browser.keys("Escape");
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await asked("src", "src の中の変更をすべて捨てて、HEAD の状態に戻します。新しいファイルは完全に削除します。元に戻せません。");
    await pressedOnce("キャンセル");
    await asked("target", "target の中の変更は、すべて新しいファイルです。元に戻すと完全に削除します。元に戻せません。");
    // A press elsewhere (the page's own, as WebDriver's click sends none).
    await browser.execute(
      (once) => {
        if (!window.__e2e_once__(once)) return;
        document.getElementById("orca-files-bar")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 5, isPrimary: true }));
      },
      onceId(),
    );
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await settle();
    expect(await callsOf(revert)).toEqual([]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
  });

  it("puts back on 「元に戻す」 with the worktree and the path, then reads the files and their marks again: a new file that was put back is gone (A-44)", async () => {
    await git();
    await waitForCount(".orca-file[data-change]", 4);
    const [revert, list, marks] = await mocks({
      orca_files_revert: null,
      orca_files_list: dirOf("", [["src", true], ["target", true], ["a.rs", false]]),
      orca_files_changes: [change("src", "changed"), change("target", "new"), change("a.rs", "changed")],
    });
    expect(await rightClickRow("b.log")).toBe(true);
    await pickItem("変更を元に戻す");
    await pressedOnce("元に戻す");
    expect(await waitForCalls(revert)).toEqual([rootArgs(["b.log"])]);
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    expect(await waitForCalls(marks)).toEqual([rootArgs(["src", "target", "a.rs"])]);
    await waitForCount("#orca-files-tree .orca-file", 3);
    expect(await names()).toEqual(["src", "target", "a.rs"]);
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await expect($(CARDS)).not.toExist();
    // A folder goes in one call with its own path.
    const second = await mock("orca_files_revert", null);
    expect(await rightClickRow("src")).toBe(true);
    await pickItem("変更を元に戻す");
    await pressedOnce("元に戻す");
    expect(await waitForCalls(second)).toEqual([rootArgs(["src"])]);
  });

  it("shows Orca's message when a write is refused, and reads the files again all the same (A-44)", async () => {
    await git();
    await waitForCount(".orca-file[data-change]", 4);
    const stage = await mock("orca_files_stage", rejects("Orca がエラーを返しました（locked）"));
    const list = await mock("orca_files_list", root());
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("ステージ");
    await waitForCalls(stage);
    await expect($(CARD)).toHaveText("Orca がエラーを返しました（locked）");
    await waitForCalls(list);
    const revert = await mock("orca_files_revert", rejects("Orca がエラーを返しました（merge）"));
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("変更を元に戻す");
    await pressedOnce("元に戻す");
    await waitForCalls(revert);
    // A card stays until it is closed (A-28), so the card of the first refusal is still under the new one.
    expect(await textsOf(CARD)).toEqual(["Orca がエラーを返しました（merge）", "Orca がエラーを返しました（locked）"]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
  });

  // A-18: the selection. A press on a row selects it (⌘ adds it or takes it off, Shift selects from the row pressed before), the selected rows are drawn in the accent color, and the delete takes all of them.
  // A press as the page gets it, with ⌘ or Shift held (the WebDriver click holds none).
  const press = (path: string, keys: { metaKey?: boolean; shiftKey?: boolean } = {}) =>
    browser.execute(
      (p, held, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(`.orca-file[data-path="${p}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...held }));
      },
      path,
      keys,
      onceId(),
    );
  const selectedPaths = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>('.orca-file[data-selected="true"]')].map((e) => e.dataset.path));
  // The color a CSS variable draws as (the variable --accent as a `color`, which is how the computed style reads it).
  const colorOf = (variable: string) =>
    browser.execute((name) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, variable);
  const look = (path: string) =>
    browser.execute((p) => {
      const node = document.querySelector(`.orca-file[data-path="${p}"]`)!;
      return { background: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color, icon: getComputedStyle(node.querySelector(".orca-file-ic")!).color };
    }, path);
  const menuTexts = () => textsOf('.menu[role="menu"] button');
  const itemColors = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>('.menu[role="menu"] button')].map((b) => getComputedStyle(b).color));

  it("selects a file on a single press and draws it in the accent color with white text, and the rows that are not selected are not", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    expect(await selectedPaths()).toEqual([]);
    const [accent, onAccent] = [await colorOf("--accent"), await colorOf("--on-accent")];
    await row("a.rs").click();
    expect(await selectedPaths()).toEqual(["a.rs"]);
    expect(await look("a.rs")).toEqual({ background: accent, color: onAccent, icon: onAccent });
    expect((await look("b.log")).background).not.toBe(accent);
    // A press on another row moves the selection, and nothing is read or opened by a single press.
    await row("b.log").click();
    expect(await selectedPaths()).toEqual(["b.log"]);
    await expect($(CONTENT)).not.toExist();
  });

  it("adds a row to the selection and takes it off with ⌘, and selects from the row pressed before to this one with Shift", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await row("a.rs").click();
    await press("b.log", { metaKey: true });
    expect(await selectedPaths()).toEqual(["a.rs", "b.log"]);
    await press("a.rs", { metaKey: true });
    expect(await selectedPaths()).toEqual(["b.log"]);
    // ⌘ on a folder selects it without opening it.
    await press("src", { metaKey: true });
    expect(await selectedPaths()).toEqual(["src", "b.log"]);
    await expect(row("src")).toHaveAttribute("aria-expanded", "false");
    // Shift counts from the row pressed last without Shift: here the folder, down to b.log.
    await press("b.log", { shiftKey: true });
    expect(await selectedPaths()).toEqual(["src", "target", "a.rs", "b.log"]);
    await press("target", { shiftKey: true });
    expect(await selectedPaths()).toEqual(["src", "target"]);
    // A press with neither key selects that row alone.
    await row("a.rs").click();
    expect(await selectedPaths()).toEqual(["a.rs"]);
  });

  it("selects a folder on a press and opens it as before, but only selects it with ⌘ or Shift", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    expect(await selectedPaths()).toEqual(["src"]);
    await waitForCount("#orca-files-tree .orca-file", 6);
    // A range can run through the rows of an open folder.
    await press("target", { shiftKey: true });
    expect(await selectedPaths()).toEqual(["src", "src/lib", "src/main.rs", "target"]);
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    // Closing the folder leaves the rows under it out of the selection.
    await row("src").click();
    await expect(row("src")).toHaveAttribute("aria-expanded", "false");
    expect(await selectedPaths()).toEqual(["src"]);
  });

  it("opens a file on a double press as before, whatever is selected", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await row("b.log").click();
    await openA();
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
  });

  it("selects a row on the right button when it is not selected, and keeps the selection when it is; several selected rows have the red 「n 件を削除」 alone in the menu", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await row("a.rs").click();
    await press("b.log", { metaKey: true });
    expect(await rightClickRow("b.log")).toBe(true);
    expect(await menuTexts()).toEqual(["2 件を削除"]);
    expect(await selectedPaths()).toEqual(["a.rs", "b.log"]);
    expect(await itemColors()).toEqual([await colorOf("--danger")]);
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    // A row that is not selected takes the selection from the others, and its menu is the usual one.
    expect(await rightClickRow("target")).toBe(true);
    expect(await selectedPaths()).toEqual(["target"]);
    expect(await menuTexts()).toEqual(["新規ファイル", "新規フォルダー", "パスのコピー", "相対パスをコピー", "移動・名前の変更", "削除"]);
  });

  it("asks once for the rows that are selected with their count, calls nothing until 「削除」, and sends them all in one call", async () => {
    await openFiles();
    await openA();
    const del = await mock("orca_files_delete", answered([["a.rs", false], ["b.log", false]]));
    const list = await mock("orca_files_list", dirOf("", [["src", true], ["target", true]]));
    await row("a.rs").click();
    await press("b.log", { metaKey: true });
    expect(await rightClickRow("b.log")).toBe(true);
    await pickItem("2 件を削除");
    await expect($(".menu")).not.toExist();
    await expect($('.pop[role="alertdialog"] p')).toHaveText("2 件を完全に削除します。元に戻せません。");
    expect(await confirmButtons()).toEqual(["削除", "キャンセル"]);
    expect(await browser.execute(() => document.activeElement?.textContent)).toBe("キャンセル");
    // 「キャンセル」 deletes nothing and keeps the selection.
    await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await settle();
    expect(await callsOf(del)).toEqual([]);
    expect(await selectedPaths()).toEqual(["a.rs", "b.log"]);
    expect(await rightClickRow("a.rs")).toBe(true);
    await pickItem("2 件を削除");
    await pressDelete();
    expect(await waitForCalls(del)).toEqual([{ path: "/work/example-app", entries: [entry("a.rs"), entry("b.log")], environment: null }]);
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 2);
    expect(await names()).toEqual(["src", "target"]);
    expect(await selectedPaths()).toEqual([]);
    // The tab of a deleted file closes, and nothing is said.
    expect(await tabTitles()).toEqual(["Write the docs"]);
    await expect($(CARDS)).not.toExist();
  });

  it("asks to delete the selected rows on the Delete key, and on the key that is called delete on a Mac, with the name of the row when it is one and the count when there are more", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const del = await mock("orca_files_delete", answered([["a.rs", false]]));
    await mock("orca_files_list", dirOf("", [["src", true], ["target", true], ["b.log", false]]));
    // Nothing selected: the key does nothing.
    await browser.keys("Delete");
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await row("a.rs").click();
    await browser.keys("Delete");
    await expect($('.pop[role="alertdialog"] p')).toHaveText("a.rs を完全に削除します。元に戻せません。");
    await browser.keys("Escape");
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    await press("b.log", { metaKey: true });
    await browser.keys("Backspace");
    await expect($('.pop[role="alertdialog"] p')).toHaveText("2 件を完全に削除します。元に戻せません。");
    await settle();
    expect(await callsOf(del)).toEqual([]);
    await pressDelete();
    expect(await waitForCalls(del)).toEqual([{ path: "/work/example-app", entries: [entry("a.rs"), entry("b.log")], environment: null }]);
  });

  it("does not ask on the Delete key while a field of the tree has the keys", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await row("a.rs").click();
    await rightClickEmpty();
    await pickItem("新規ファイル");
    await waitForCount(".orca-file-new", 1);
    await browser.keys("Delete");
    await browser.keys("Backspace");
    await expect($('.pop[role="alertdialog"]')).not.toExist();
  });

  it("sends a folder and the rows under it that are selected together, and draws what the answer says is gone: the folder alone", async () => {
    await openFiles();
    await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
    const del = await mock("orca_files_delete", answered([["src", true]]));
    const list = await mock("orca_files_list", dirOf("", [["target", true], ["a.rs", false], ["b.log", false]]));
    await press("src/main.rs", { metaKey: true });
    expect(await selectedPaths()).toEqual(["src", "src/main.rs"]);
    await browser.keys("Delete");
    await expect($('.pop[role="alertdialog"] p')).toHaveText("2 件を完全に削除します。元に戻せません。");
    await pressDelete();
    expect(await waitForCalls(del)).toEqual([{ path: "/work/example-app", entries: [entry("src", true), entry("src/main.rs")], environment: null }]);
    // The folders the gone entries were in: the root, once.
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 3);
    expect(await names()).toEqual(["target", "a.rs", "b.log"]);
    expect(await selectedPaths()).toEqual([]);
  });

  it("reads each folder the deleted rows were in once, side by side, and shows the message of the entry that failed", async () => {
    await openFiles();
    await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
    const del = await mock("orca_files_delete", answered([["src/main.rs", false], ["a.rs", false]], "Orca がエラーを返しました（forbidden）"));
    const list = await mock("orca_files_list", dirOf("src", [["lib", true]]));
    // The press that opened the folder selected it: ⌘ takes it off.
    await press("src", { metaKey: true });
    await press("src/main.rs", { metaKey: true });
    await press("a.rs", { metaKey: true });
    await press("b.log", { metaKey: true });
    expect(await selectedPaths()).toEqual(["src/main.rs", "a.rs", "b.log"]);
    await browser.keys("Delete");
    await pressDelete();
    expect(await waitForCalls(del)).toEqual([{ path: "/work/example-app", entries: [entry("src/main.rs"), entry("a.rs"), entry("b.log")], environment: null }]);
    await expect($(CARD)).toHaveText("Orca がエラーを返しました（forbidden）");
    const asked = (await waitForCalls(list, 2)) as { dir: string }[];
    expect(asked.map((c) => c.dir).sort()).toEqual(["", "src"]);
  });

  it("shows the message of a delete that Rust refused, and changes nothing: the selection and the tree stay", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const del = await mock("orca_files_delete", rejects("ファイルの場所が正しくありません"));
    const list = await mock("orca_files_list", dirOf("", []));
    await row("a.rs").click();
    await press("b.log", { metaKey: true });
    await browser.keys("Delete");
    await pressDelete();
    await waitForCalls(del);
    await expect($(CARD)).toHaveText("ファイルの場所が正しくありません");
    await settle();
    expect(await callsOf(list)).toEqual([]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
    expect(await selectedPaths()).toEqual(["a.rs", "b.log"]);
  });

  // A-18: the move. 「移動・名前の変更」 turns the row into a field with its path from the worktree, and a row is dragged onto a folder or onto the empty part of the tree; Rust moves it.
  async function askMove(path: string) {
    expect(await rightClickRow(path)).toBe(true);
    await pickItem("移動・名前の変更");
    await waitForCount(".orca-file-new", 1);
  }
  // The field of the path: its text, what is selected in it, its label and its placeholder.
  const moveField = () =>
    browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>("#orca-files-tree .orca-file-input")!;
      return { value: input.value, selected: [input.selectionStart, input.selectionEnd], label: input.getAttribute("aria-label"), placeholder: input.placeholder, focused: document.activeElement === input };
    });
  // Types `value` as the whole text of the field (value, then input).
  const setField = (value: string) =>
    browser.execute(
      (v, once) => {
        if (!window.__e2e_once__(once)) return;
        const input = document.querySelector<HTMLInputElement>("#orca-files-tree .orca-file-input")!;
        input.value = v;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      value,
      onceId(),
    );
  // The pointer on the tree, as the page gets it (the tree listens for pointer events): for each step its kind and where it is, the row of a path (the press at its middle, a move or a release at four fifths of its width) or "empty", the part of the tree under its rows. The press goes to the row, the rest to the document.
  const pointer = (steps: ["pointerdown" | "pointermove" | "pointerup", string][]) =>
    browser.execute(
      (list, once) => {
        if (!window.__e2e_once__(once)) return;
        for (const [type, where] of list) {
          const tree = document.getElementById("orca-files-tree")!.getBoundingClientRect();
          const target = where === "empty" ? null : document.querySelector(`.orca-file[data-path="${where}"]`)!;
          const r = target?.getBoundingClientRect();
          const [x, y] = r ? [r.left + r.width * (type === "pointerdown" ? 0.5 : 0.8), r.top + r.height / 2] : [tree.left + 20, tree.bottom - 12];
          (type === "pointerdown" ? target! : document).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 4, isPrimary: true }));
        }
      },
      steps,
      onceId(),
    );
  const dragRow = (from: string, to: string) =>
    pointer([
      ["pointerdown", from],
      ["pointermove", to],
      ["pointerup", to],
    ]);
  const dropMark = (path: string) => browser.execute((p) => (p === "" ? document.getElementById("orca-files-tree")! : document.querySelector<HTMLElement>(`.orca-file[data-path="${p}"]`)!).dataset.drop ?? null, path);
  async function openSrc() {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await row("src").click();
    await waitForCount("#orca-files-tree .orca-file", 6);
  }

  it("turns the row into a field with its path from the worktree, the keys in it and the name selected, when the move is chosen from the menu", async () => {
    await openSrc();
    await askMove("src/main.rs");
    expect(await treeOrder()).toEqual(["src", "src/lib", "[field]", "target", "a.rs", "b.log"]);
    // The name without its extension is selected: `main` of `src/main.rs`.
    expect(await moveField()).toEqual({ value: "src/main.rs", selected: [4, 8], label: "移動先のパス", placeholder: "", focused: true });
    await browser.keys("Escape");
    await waitForCount(".orca-file-new", 0);
    // A folder's name is selected whole, and the folder stays open under the field.
    await askMove("src");
    expect(await treeOrder()).toEqual(["[field]", "src/lib", "src/main.rs", "target", "a.rs", "b.log"]);
    expect(await moveField()).toEqual({ value: "src", selected: [0, 3], label: "移動先のパス", placeholder: "", focused: true });
  });

  it("moves the entry to the path typed on Enter, with the worktree and both paths, and reads its folder again", async () => {
    await openSrc();
    const move = await mock("orca_file_move", null);
    const list = await mock("orca_files_list", dirOf("src", [["lib", true], ["renamed.rs", false]]));
    await askMove("src/main.rs");
    // The keys replace the selected name.
    await browser.keys("renamed");
    await browser.keys("Enter");
    expect(await waitForCalls(move)).toEqual([{ path: HERE, from: "src/main.rs", to: "src/renamed.rs", environment: null }]);
    expect(await waitForCalls(list)).toEqual([{ path: HERE, dir: "src", ignored: false, environment: null }]);
    await waitForCount(".orca-file-new", 0);
    await browser.waitUntil(async () => (await names()).includes("renamed.rs"), { timeoutMsg: "the folder was never drawn again" });
    expect(await treeOrder()).toEqual(["src", "src/lib", "src/renamed.rs", "target", "a.rs", "b.log"]);
    await expect($(CARDS)).not.toExist();
    await settle();
    expect(await callsOf(list)).toHaveLength(1);
  });

  it("sends the trimmed path of another folder, and reads the folder it left and the nearest folder read of the one it went to", async () => {
    await openSrc();
    const move = await mock("orca_file_move", null);
    const list = await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await askMove("a.rs");
    await setField("  src/new/deep/a.rs ");
    await browser.keys("Enter");
    expect(await waitForCalls(move)).toEqual([{ path: HERE, from: "a.rs", to: "src/new/deep/a.rs", environment: null }]);
    // src/new and src/new/deep were never read: src is the nearest folder that was.
    expect((await waitForCalls(list, 2)).map((c) => (c as { dir: string }).dir)).toEqual(["", "src"]);
    await waitForCount(".orca-file-new", 0);
  });

  it("cancels the move on Escape, on a blank path, on the same path and when the field loses the keys unchanged, and calls nothing", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const move = await mock("orca_file_move", null);
    await askMove("a.rs");
    await setField("c.rs");
    await browser.keys("Escape");
    await waitForCount(".orca-file-new", 0);
    await askMove("a.rs");
    await setField("   ");
    await browser.keys("Enter");
    await waitForCount(".orca-file-new", 0);
    await askMove("a.rs");
    await browser.keys("Enter");
    await waitForCount(".orca-file-new", 0);
    await askMove("a.rs");
    await blurField();
    await waitForCount(".orca-file-new", 0);
    await settle();
    expect(await callsOf(move)).toEqual([]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
  });

  it("moves when the field loses the keys after another path was typed", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const move = await mock("orca_file_move", null);
    await askMove("a.rs");
    await setField("c.rs");
    await blurField();
    expect(await waitForCalls(move)).toEqual([{ path: HERE, from: "a.rs", to: "c.rs", environment: null }]);
    await waitForCount(".orca-file-new", 0);
  });

  it("keeps the field and moves nothing when it loses the keys because the window went to the back", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const move = await mock("orca_file_move", null);
    await askMove("a.rs");
    await setField("c.rs");
    // The window is not the front one: the document says it has no focus.
    await browser.execute(() => {
      document.hasFocus = () => false;
      (document.activeElement as HTMLElement).blur();
    });
    await settle();
    expect(await callsOf(move)).toEqual([]);
    await waitForCount(".orca-file-new", 1);
    expect((await moveField()).value).toBe("c.rs");
    await browser.execute(() => {
      delete (document as { hasFocus?: unknown }).hasFocus;
    });
  });

  it("keeps the field and asks nothing on Enter while a move by a drag is on its way, and moves on Enter after it", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const move = await mock("orca_file_move", holds);
    await mock("orca_files_list", dirOf("", [["src", true], ["target", true], ["a.rs", false]]));
    await dragRow("b.log", "src");
    await waitForCalls(move);
    await askMove("a.rs");
    await setField("c.rs");
    await browser.keys("Enter");
    await settle();
    expect(await callsOf(move)).toHaveLength(1);
    await waitForCount(".orca-file-new", 1);
    await release(move, null);
    await waitForCount("#orca-files-tree .orca-file", 2);
    expect((await moveField()).value).toBe("c.rs");
    await browser.keys("Enter");
    expect((await waitForCalls(move, 2))[1]).toEqual({ path: HERE, from: "a.rs", to: "c.rs", environment: null });
    await release(move, null);
    await waitForCount(".orca-file-new", 0);
  });

  it("says the name is taken when Orca refuses the place, moves nothing and takes the field away", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const move = await mock("orca_file_move", rejects("同じ名前があります"));
    const list = await mock("orca_files_list", dirOf("", []));
    await askMove("a.rs");
    await setField("b.log");
    await browser.keys("Enter");
    await waitForCalls(move);
    await expect($(CARD)).toHaveText("同じ名前があります");
    await waitForCount(".orca-file-new", 0);
    await settle();
    expect(await callsOf(list)).toEqual([]);
    expect(await names()).toEqual(["src", "target", "a.rs", "b.log"]);
  });

  it("moves a row dragged onto a folder into it, and reads the folder it left again", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const move = await mock("orca_file_move", null);
    const list = await mock("orca_files_list", dirOf("", [["src", true], ["target", true], ["b.log", false]]));
    await dragRow("a.rs", "src");
    expect(await waitForCalls(move)).toEqual([{ path: HERE, from: "a.rs", to: "src/a.rs", environment: null }]);
    // src is closed and was never read, so the root is what is read.
    expect(await waitForCalls(list)).toEqual([{ path: HERE, dir: "", ignored: false, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 3);
    expect(await names()).toEqual(["src", "target", "b.log"]);
    // The press that ended the drag opened no folder, and nothing of the drag is left.
    await expect(row("src")).toHaveAttribute("aria-expanded", "false");
    await expect($(".orca-file-drag")).not.toExist();
    expect(await dropMark("src")).toBeNull();
    await expect($(CARDS)).not.toExist();
  });

  it("marks the folder under a dragged row, shows the name at the pointer, and opens a closed folder the pointer rests on", async () => {
    await openFiles();
    await waitForCount("#orca-files-tree .orca-file", 4);
    const move = await mock("orca_file_move", null);
    const list = await mock("orca_files_list", dirOf("src", [["lib", true], ["main.rs", false]]));
    await pointer([
      ["pointerdown", "a.rs"],
      ["pointermove", "src"],
    ]);
    await expect($(".orca-file-drag")).toHaveText("a.rs");
    expect(await dropMark("src")).toBe("true");
    expect(await dropMark("target")).toBeNull();
    expect(await dropMark("")).toBeNull();
    // The pointer rests on src, which is closed: it opens, and is still the place of the drop.
    expect(await waitForCalls(list)).toEqual([{ path: HERE, dir: "src", ignored: false, environment: null }]);
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    await waitForCount("#orca-files-tree .orca-file", 6);
    expect(await dropMark("src")).toBe("true");
    expect(await callsOf(move)).toEqual([]);
    // A folder inside it is a place too.
    await pointer([["pointermove", "src/lib"]]);
    expect(await dropMark("src/lib")).toBe("true");
    expect(await dropMark("src")).toBeNull();
    await pointer([["pointerup", "src/lib"]]);
    expect(await waitForCalls(move)).toEqual([{ path: HERE, from: "a.rs", to: "src/lib/a.rs", environment: null }]);
    await expect($(".orca-file-drag")).not.toExist();
    expect(await dropMark("src/lib")).toBeNull();
  });

  it("moves a row dragged onto the empty part of the tree to the root of the worktree, and reads both folders again", async () => {
    await openSrc();
    const move = await mock("orca_file_move", null);
    const list = await mock("orca_files_list", dirOf("src", [["lib", true]]));
    await pointer([
      ["pointerdown", "src/main.rs"],
      ["pointermove", "empty"],
    ]);
    expect(await dropMark("")).toBe("true");
    await pointer([["pointerup", "empty"]]);
    expect(await waitForCalls(move)).toEqual([{ path: HERE, from: "src/main.rs", to: "main.rs", environment: null }]);
    expect((await waitForCalls(list, 2)).map((c) => (c as { dir: string }).dir)).toEqual(["src", ""]);
    expect(await dropMark("")).toBeNull();
  });

  it("does nothing for a row dropped on the folder it is in, on itself, inside itself, on a file and outside the tree", async () => {
    await openSrc();
    const move = await mock("orca_file_move", null);
    // a.rs is in the root already, and src/main.rs in src.
    await pointer([
      ["pointerdown", "a.rs"],
      ["pointermove", "empty"],
    ]);
    await expect($(".orca-file-drag")).toHaveText("a.rs");
    expect(await dropMark("")).toBeNull();
    await pointer([["pointerup", "empty"]]);
    await dragRow("src/main.rs", "src");
    // A folder on itself and on a folder inside it.
    await dragRow("src", "src");
    await pointer([
      ["pointerdown", "src"],
      ["pointermove", "src/lib"],
    ]);
    expect(await dropMark("src/lib")).toBeNull();
    await pointer([["pointerup", "src/lib"]]);
    // A file's row is no place.
    await dragRow("a.rs", "b.log");
    // Escape ends a drag: the release after it moves nothing.
    await pointer([
      ["pointerdown", "a.rs"],
      ["pointermove", "src"],
    ]);
    expect(await dropMark("src")).toBe("true");
    await browser.keys("Escape");
    await expect($(".orca-file-drag")).not.toExist();
    expect(await dropMark("src")).toBeNull();
    await pointer([["pointerup", "src"]]);
    await settle();
    expect(await callsOf(move)).toEqual([]);
    await expect($(".orca-file-drag")).not.toExist();
    expect(await names()).toEqual(["src", "lib", "main.rs", "target", "a.rs", "b.log"]);
  });

  it("gives the tab of a moved file its new path and title, keeps its typing, and saves it to the new path only after the move", async () => {
    await openFiles();
    await openA();
    const [move, write] = await mocks({
      orca_file_move: holds,
      orca_file_write: saved("sig-2"),
      orca_files_list: dirOf("", [["src", true], ["target", true], ["b.log", false], ["c.rs", false]]),
    });
    await askMove("a.rs");
    await setField("c.rs");
    await browser.keys("Enter");
    await waitForCalls(move);
    // Typing while the move is on its way waits: nothing is saved to the path the file leaves.
    await type("// x\n");
    await browser.pause(400);
    expect(await callsOf(write)).toEqual([]);
    expect(await tabTitles()).toEqual(["Write the docs", "a.rs"]);
    await release(move, null);
    await browser.waitUntil(async () => (await tabTitles())[1] === "c.rs", { timeoutMsg: "the tab never took the new name" });
    await expect($(".orca-edit-path")).toHaveText("c.rs");
    await waitForText("fn main() {}\n// x\n");
    expect(await waitForCalls(write)).toEqual([{ path: HERE, relative: "c.rs", content: "fn main() {}\n// x\n", crlf: false, signature: "sig-1", environment: null }]);
    await expect(stateText()).toHaveText("保存しました");
    // The moved file is the one drawn as open.
    await expect(row("c.rs")).toHaveAttribute("data-open", "true");
  });

  it("gives the tabs of the files under a moved folder their new paths, and keeps the path of a tab when the move fails", async () => {
    await openSrc();
    await mock("orca_file_read", text("fn main() {}\n", "sig-m"));
    await doublePress("src/main.rs");
    await waitForText("fn main() {}\n");
    const move = await mock("orca_file_move", rejects("Orca がエラーを返しました（forbidden）"));
    await dragRow("src", "target");
    await waitForCalls(move);
    await expect($(CARD)).toHaveText("Orca がエラーを返しました（forbidden）");
    await expect($(".orca-edit-path")).toHaveText("src/main.rs");
    await mock("orca_file_move", null);
    await dragRow("src", "target");
    expect(await waitForCalls(move)).toEqual([{ path: HERE, from: "src", to: "target/src", environment: null }]);
    await expect($(".orca-edit-path")).toHaveText("target/src/main.rs");
    expect(await tabTitles()).toEqual(["Write the docs", "main.rs"]);
  });

});
