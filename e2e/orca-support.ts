import type { MarkdownParts } from "../ts/bindings/MarkdownParts";
import type { MarkdownPatchResult } from "../ts/bindings/MarkdownPatchResult";
import type { OrcaCommit } from "../ts/bindings/OrcaCommit";
import type { OrcaCommitFile } from "../ts/bindings/OrcaCommitFile";
import type { OrcaCommitFiles } from "../ts/bindings/OrcaCommitFiles";
import type { OrcaCommitList } from "../ts/bindings/OrcaCommitList";
import type { OrcaDiffRow } from "../ts/bindings/OrcaDiffRow";
import type { OrcaFileDiff } from "../ts/bindings/OrcaFileDiff";
import type { OrcaLocal } from "../ts/bindings/OrcaLocal";
import type { OrcaOverview } from "../ts/bindings/OrcaOverview";
import type { OrcaRow } from "../ts/bindings/OrcaRow";
import type { OrcaStreamEvent } from "../ts/bindings/OrcaStreamEvent";
import type { OrcaTerminal } from "../ts/bindings/OrcaTerminal";
import type { OrcaWorktree } from "../ts/bindings/OrcaWorktree";
import type { OrcaDir } from "../ts/bindings/OrcaDir";
import type { OrcaFileText } from "../ts/bindings/OrcaFileText";
import type { OrcaGitChange } from "../ts/bindings/OrcaGitChange";
import type { OrcaGitMark } from "../ts/bindings/OrcaGitMark";
import type { OrcaSaved } from "../ts/bindings/OrcaSaved";
import type { OrcaStarted } from "../ts/bindings/OrcaStarted";
import type { PaneLayout } from "../ts/bindings/PaneLayout";
import type { PaneNode } from "../ts/bindings/PaneNode";
import { boot, count, inbox, mock, onceId, orcaOverview as readOf, orcaRow, orcaWorktree, streamList as streamOf, textsOf, waitForCalls, waitForCount } from "./support";

// A finished agent has one stop time that every read of it repeats, as Orca's `updatedAt` does: a stopped row with a newer time is a new notice (A-6).
const DONE_AT = Date.now() - 18 * 60_000 - 5_000;
export const sample = () => [
  orcaRow("example-app", "feat/a", "Write the docs", { minutes: 2 }),
  orcaRow("example-api", "main", "Fix the parser", { group: "waiting", minutes: 5 }),
  orcaRow("example-web", "dev", "Update the page", { minutes: 11, handle: null, paneKey: null }),
  orcaRow("example-lib", "feature/x", "Opened the pull request.", { group: "done", atMs: DONE_AT }),
];
export const worktrees = () => [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-api", "main")];

const placed = <T extends { environment?: string | null }>(items: T[], environment: string | null): T[] => (environment === null ? items : items.map((item) => (item.environment === undefined ? { ...item, environment } : item)));

export const orcaOverview = (rows: OrcaRow[], worktrees: OrcaWorktree[] = [], extra: Partial<OrcaOverview> = {}): OrcaOverview => {
  const read = readOf(rows, worktrees, extra);
  const at = read.target;
  return { ...read, rows: placed(read.rows, at), worktrees: placed(read.worktrees, at), projects: placed(read.projects, at), terminals: placed(read.terminals, at) };
};

export const streamList = (rows: OrcaRow[], worktrees: OrcaWorktree[] = [], terminals: OrcaTerminal[] = [], environment: string | null = "Studio"): OrcaStreamEvent => {
  const event = streamOf(rows, worktrees, terminals);
  if (event.kind !== "list") return event;
  return { ...event, rows: placed(event.rows, environment), worktrees: placed(event.worktrees, environment), projects: placed(event.projects, environment), terminals: placed(event.terminals, environment) };
};

export const onThisMachine = (read: OrcaOverview, ...repos: string[]): OrcaOverview => {
  const keys = repos.map((repo) => `proj_${repo}`);
  const move = <T extends { environment?: string | null }>(items: T[], keyOf: (item: T) => string): T[] => items.map((item) => (keys.includes(keyOf(item)) ? { ...item, environment: null } : item));
  return { ...read, rows: move(read.rows, (r) => r.projectKey), worktrees: move(read.worktrees, (w) => w.projectKey), projects: move(read.projects, (p) => p.key), terminals: move(read.terminals, (t) => t.projectKey) };
};

export const beside = (rows: OrcaRow[], worktrees: OrcaWorktree[] = [], extra: Partial<OrcaLocal> = {}): OrcaLocal => {
  const { state, message, rows: held, worktrees: trees, projects, terminals } = readOf(rows, worktrees);
  return { state, message, rows: held, worktrees: trees, projects, terminals, ...extra };
};

export const studio = { target: "Studio", environments: ["Studio", "Lab"] };

export async function openOrca(value = orcaOverview(sample(), worktrees()), fixtures: Record<string, unknown> = {}) {
  await boot({ inbox: inbox(), orca_overview: value, ...fixtures });
  await $("#nav-orca").click();
  await expect($("#orca")).toBeDisplayed();
}

export async function showAgain() {
  await $("#nav-mail").click();
  await $("#nav-orca").click();
  await expect($("#orca")).toBeDisplayed();
}

export const selectedTab = () => $('.orca-tabs [role="tab"][aria-selected="true"]');
export const tabTitles = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-tabs .orca-tab-btn")].map((b) => b.querySelector(".orca-tab-title")?.textContent ?? b.title));
export const tabOf = (id: string) => $(`.orca-tabs [data-tab="${id}"]`);
export const claudeTab = (repo: string) => `claude:tab_${repo}:leaf_1`;

// The driver's click focuses the button after the page's handler ran, which no real press does, so the press is made by the page.
export async function pickItem(label: string) {
  await browser.execute(
    (id, text) => {
      if (!window.__e2e_once__(id)) return;
      [...document.querySelectorAll<HTMLElement>('.menu[role="menu"] button')].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === text)!.click();
    },
    onceId(),
    label,
  );
}

const FILES_TOGGLE =
  '#orca-body:has(#orca-files[hidden]) .orca-pane[data-focused="true"] .orca-pane-tool[data-mode="files"], #orca-body:has(#orca-files[hidden]):not(:has(.orca-pane[data-focused="true"])) .orca-pane .orca-pane-tool[data-mode="files"], #orca-files:not([hidden]) .orca-files-mode[aria-pressed="true"]';
export const filesToggle = () => $(FILES_TOGGLE);

export const project = (name: string) => $(`//*[@id="orca-list"]//button[contains(@class,"orca-project")][.//span[@class="orca-project-name"][. = "${name}"]]`);

export async function selectProject(name: string) {
  const openTab = $(`//*[@id="orca-ptabs"]//div[contains(@class,"orca-ptab")][.//span[@class="orca-ptab-title"][. = "${name}"]]//button[contains(@class,"orca-ptab-btn")]`);
  const pickerItem = $(`//div[contains(@class,"project-picker")]//button[contains(@class,"orca-project")][.//span[@class="orca-project-name"][. = "${name}"]]`);
  // One round trip: wait out a pending read of the list, then press the open tab, else the shown row of the stopped list, in the page (their handlers are `onclick`, and a repeated run presses the same tab again).
  let pressed = "pending";
  await browser.waitUntil(async () => {
    pressed = await browser.execute((title) => {
      if (document.querySelector("#orca-feed .pending")) return "pending";
      const named = (rows: Iterable<Element>, label: string) => [...rows].find((row) => [...row.querySelectorAll(label)].some((one) => one.textContent === title));
      const tab = named(document.querySelectorAll('#orca-ptabs div[class*="orca-ptab"]'), ".orca-ptab-title")?.querySelector<HTMLElement>('button[class*="orca-ptab-btn"]');
      if (tab) {
        tab.click();
        return "pressed";
      }
      const row = named(document.querySelectorAll('#orca-stopped-feed button[class*="orca-project"]'), ".orca-project-name") as HTMLElement | undefined;
      if (row && row.getClientRects().length > 0 && row.checkVisibility({ checkVisibilityCSS: true })) {
        row.click();
        return "pressed";
      }
      return "none";
    }, name);
    return pressed !== "pending";
  });
  if (pressed === "pressed") return;
  await browser.waitUntil(async () => {
    if (await openTab.isExisting()) return true;
    if (!(await $(".project-picker").isExisting())) {
      await $("#orca-ptabbar .orca-pplus").click();
      await $(".project-picker input").setValue(name);
    }
    if (await pickerItem.isExisting()) return true;
    if (await $(".project-picker").isExisting()) await browser.keys("\u{E00C}");
    return false;
  });
  if (await openTab.isExisting()) {
    await openTab.click();
    return;
  }
  await pickerItem.click();
  await $(".project-picker .picker-open").click();
}

// CodeMirror 6 draws only the lines near the window, so a spec that reads or moves the caret by an offset keeps to the lines at the top.
export const CONTENT = ".orca-edit-body .cm-content";

// Read from the editor (`window.__e2e_editors__`), because the page draws only the lines near the window.
export const editorText = () =>
  browser.execute(() => {
    const dom = document.querySelector(".orca-edit-body .cm-editor");
    return window.__e2e_editors__.find((editor) => editor.dom === dom)?.text() ?? "";
  });

export async function waitForText(content: string) {
  let last = "";
  try {
    await browser.waitUntil(async () => {
      last = await editorText();
      return last === content;
    });
  } catch {
    throw new Error(`the editor holds ${JSON.stringify(last)}, not ${JSON.stringify(content)}`);
  }
}

export const charBoxes = (...offsets: number[]) =>
  browser.execute((list) => {
    const lines = [...(document.querySelector(".orca-edit-body .cm-content")?.querySelectorAll(".cm-line") ?? [])];
    return list.map((offset) => {
      let left = offset;
      for (const line of lines) {
        const length = line.textContent!.length;
        if (left >= length) {
          left -= length + 1;
          continue;
        }
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
          if (left >= node.length) {
            left -= node.length;
            continue;
          }
          const range = document.createRange();
          range.setStart(node, left);
          range.setEnd(node, left + 1);
          const box = range.getBoundingClientRect();
          return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
        }
        return null;
      }
      return null;
    });
  }, offsets);
export type CharBox = NonNullable<Awaited<ReturnType<typeof charBoxes>>[number]>;

// The window of the E2E build has no focus (`document.hasFocus()` is false), and the editor draws its caret, its band and its selection only while its document has the focus: the page says it has, as the window of the owner has it.
export const claimFocus = () =>
  browser.execute(() => {
    document.hasFocus = () => true;
  });

export const focusEditor = (body = ".orca-edit-body") =>
  browser.execute((selector) => {
    document.hasFocus = () => true;
    const content = document.querySelector<HTMLElement>(`${selector} .cm-content`)!;
    content.focus({ preventScroll: true });
    content.dispatchEvent(new FocusEvent("focus"));
  }, body);

export const blurEditor = () =>
  browser.execute(() => {
    delete (document as { hasFocus?: unknown }).hasFocus;
    const content = document.querySelector<HTMLElement>(".orca-edit-body .cm-content")!;
    content.blur();
    content.dispatchEvent(new FocusEvent("blur"));
  });

const frames = () => browser.execute("return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");

// The editor takes the selection of the page at the `selectionchange` that follows.
export async function setCaret(start: number, end = start) {
  await focusEditor();
  await browser.execute(
    (a, b) => {
      const lines = [...document.querySelector(".orca-edit-body .cm-content")!.querySelectorAll(".cm-line")];
      const place = (offset: number): [Node, number] => {
        let left = offset;
        for (const line of lines) {
          const length = line.textContent!.length;
          if (left > length) {
            left -= length + 1;
            continue;
          }
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
            if (left <= node.length) return [node, left];
            left -= node.length;
          }
          return [line, 0];
        }
        const last = lines[lines.length - 1];
        return [last, last.childNodes.length];
      };
      const [anchor, anchorAt] = place(a);
      const [focus, focusAt] = place(b);
      const range = document.createRange();
      range.setStart(anchor, anchorAt);
      range.setEnd(focus, focusAt);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      // The editor reads the selection at this event, in this task, before the focus timer or a redraw of the lines writes its own selection back over it.
      document.dispatchEvent(new Event("selectionchange"));
    },
    start,
    end,
  );
  await frames();
}

// The editor puts its selection in the page only while it has the focus (`claimFocus`).
export const caretOffset = () =>
  browser.execute(() => {
    const content = document.querySelector(".orca-edit-body .cm-content")!;
    const selection = getSelection()!;
    const node = selection.focusNode;
    if (node === null || !content.contains(node)) return null;
    const lines = [...content.querySelectorAll(".cm-line")];
    const line = node === content ? lines[Math.min(selection.focusOffset, lines.length - 1)] : (node instanceof Element ? node : node.parentElement!).closest(".cm-line")!;
    const before = lines.slice(0, lines.indexOf(line)).reduce((n, l) => n + l.textContent!.length + 1, 0);
    if (node === content) return before + (selection.focusOffset >= lines.length ? line.textContent!.length : 0);
    const range = document.createRange();
    range.setStart(line, 0);
    range.setEnd(node, selection.focusOffset);
    return before + range.toString().length;
  });

const META = "\u{E03D}";
const ENTER = "\u{E007}";
const TAB = "\u{E004}";
const BACKSPACE = "\u{E003}";
const ARROW_DOWN = "\u{E015}";

async function typeKeys(text: string) {
  for (const part of text.split(/(\n|\t)/)) {
    if (part === "\n") await browser.keys(ENTER);
    else if (part === "\t") await browser.keys(TAB);
    else if (part !== "") await browser.keys(part);
  }
}

// The page says its window has the focus until the keys are typed.
export async function typeIn(add: string, body = ".orca-edit-body") {
  await focusEditor(body);
  await browser.keys([META, ARROW_DOWN]);
  await typeKeys(add);
  await browser.execute(() => {
    delete (document as { hasFocus?: unknown }).hasFocus;
  });
}

export async function setText(value: string) {
  await focusEditor();
  await browser.keys([META, "a"]);
  await browser.keys(BACKSPACE);
  await typeKeys(value);
  await browser.execute(() => {
    delete (document as { hasFocus?: unknown }).hasFocus;
  });
}

const ALT = "\u{E00A}";
export const pressFold = () => browser.keys([ALT, META, "["]);
export const pressUnfold = () => browser.keys([ALT, META, "]"]);

export const pressTab = () => browser.keys(TAB);
export const pressEnter = () => browser.keys(ENTER);

export const twoWorktrees = () => [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" }), orcaWorktree("example-api", "main")];
export const reply: OrcaStarted = { paneKey: "tab_new:leaf_1", handle: "term_new" };
export const noPane: OrcaStarted = { paneKey: null, handle: null };
export const created: OrcaStarted = { paneKey: null, handle: "term_new_sh" };
export const CLAUDE = "Claude を起動";
export const TERMINAL = "ターミナルを開く";
export const SCRATCHPAD = "スクラッチパッド";
export const claudeAgent = { id: "claude", name: "Claude", default: true };
export const antigravity = { id: "antigravity", name: "Antigravity", default: false };
export const ANTIGRAVITY = "Antigravity を起動";
export const menuItems = () => browser.execute(() => [...document.querySelectorAll('.menu[role="menu"] button:not(.orca-start-project)')].map((b) => b.getAttribute("aria-label") ?? b.textContent));
export const marked = () => browser.execute(() => document.getElementById("nav-orca")!.classList.contains("working"));
export const sessionRow = (repo: string) => $(`#orca-feed .orca-active[data-session="${claudeTab(repo)}"]`);
export const pressed = (repo: string) => sessionRow(repo).getAttribute("aria-pressed");
export const PANE = { cols: expect.any(Number), rows: expect.any(Number) };
export const focusWindow = () =>
  browser.execute(() => {
    document.hasFocus = () => true;
  });
export const screenText = () => $(".orca-term .orca-term-box:not([hidden]) .xterm-rows").getText();
export const projectTab = (repo: string) => $(`#orca-ptabs .orca-ptab[data-project="proj_${repo}"] .orca-ptab-btn`);

export async function pickProject(repo: string) {
  await selectProject(repo);
  await expect(projectTab(repo)).toHaveAttribute("aria-selected", "true");
}

export async function pressPlus(selector = ".orca-plus") {
  await browser.execute(
    (id, plus) => {
      if (window.__e2e_once__(id)) document.querySelector<HTMLElement>(plus)!.click();
    },
    onceId(),
    selector,
  );
  await expect($('.menu[role="menu"]')).toBeDisplayed();
}

export async function plus(repo: string, label: string) {
  await pickProject(repo);
  await pressPlus();
  await pickItem(label);
}

export async function plusIn(repo: string, label: string, path: string) {
  await plus(repo, label);
  await expect($(".orca-dest-pop")).toBeDisplayed();
  await $(`.orca-dest-pop button[data-path="${path}"]`).click();
}

export async function select(repo: string) {
  await sessionRow(repo).click();
  await expect(sessionRow(repo)).toHaveAttribute("aria-pressed", "true");
}

export type OrcaTestRow = ReturnType<typeof orcaRow>;
export const expectCount = (n: number) => (n === 0 ? expect($("#nav-orca .nav-count")).not.toBeDisplayed() : expect($("#nav-orca .nav-count")).toHaveText(String(n)));

export async function reread(rows: OrcaTestRow[], extra: Partial<Parameters<typeof orcaOverview>[2]> = {}) {
  const read = orcaOverview(rows, worktrees(), extra);
  const overview = await mock("orca_overview", read);
  await showAgain();
  await waitForCalls(overview);
  const drawn = read.rows
    .flatMap((r) => (r.paneKey === null ? [] : r.agent === "claude" ? [`claude:${r.paneKey}`] : r.handle === null ? [] : [`orca:${r.handle}`]))
    .sort();
  await browser.waitUntil(
    async () => JSON.stringify((await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-active")].map((r) => r.dataset.session))).sort()) === JSON.stringify(drawn),
    { timeoutMsg: "the list of active sessions did not draw the read" },
  );
}

export const working = (repo: string, extra: Partial<OrcaTestRow> = {}) => orcaRow(repo, "main", `Task of ${repo}`, extra);
export const STOPPED_AT = Date.now() - 125_000;
export const finished = (repo: string, extra: Partial<OrcaTestRow> = {}) => working(repo, { group: "done", atMs: STOPPED_AT, ...extra });
export const stopped = (repo: string) => finished(repo, { status: "interrupted" });

export const dragDivider = (fraction: number) =>
  browser.execute((f) => {
    const box = document.getElementById("orca")!.getBoundingClientRect();
    const at = (x: number): PointerEventInit => ({ bubbles: true, cancelable: true, pointerId: 7, button: 0, clientX: box.left + box.width * x, clientY: box.top + 80 });
    document.getElementById("orca-split")!.dispatchEvent(new PointerEvent("pointerdown", at(0.3)));
    document.dispatchEvent(new PointerEvent("pointermove", at(f)));
    document.dispatchEvent(new PointerEvent("pointerup", at(f)));
  }, fraction);

export const filePaneNode = (id: string, tabs: string[], selected = tabs[0]): PaneNode => ({ kind: "pane", id, tabs, selected });
export const filePaneLayout = (root: PaneNode, focus: string): PaneLayout => ({ root, focus });
export const dirOf = (dir: string, entries: [string, boolean, boolean?, string?][]): OrcaDir => ({
  entries: entries.map(([name, isDirectory, ignored = false, icon = null]) => ({ name, path: dir === "" ? name : `${dir}/${name}`, isDirectory, ignored, icon })),
  total: entries.length,
});
export const fileRoot = () =>
  dirOf("", [
    ["src", true],
    ["target", true],
    ["a.rs", false],
    ["b.log", false],
  ]);
export const fileRootIgnored = ["target", "b.log"];
export const fileChange = (path: string, mark: OrcaGitMark): OrcaGitChange => ({ path, mark });
export const fileText = (content: string, signature = "sig-1", language = "plaintext"): OrcaFileText => ({ content, crlf: false, signature, language });
export const fileSaved = (signature: string): OrcaSaved => ({ state: "saved", signature });
export const fileNames = () => textsOf("#orca-files-tree .orca-file-name");
export const fileRow = (path: string) => $(`#orca-files-tree .orca-file[data-path="${path}"]`);
export const fileStateText = () => $(".orca-edit-state");
export const fileDirtyMarks = () => count(".orca-tab-dirty");

export async function openOrcaFiles(fixtures: Record<string, unknown> = {}, value = orcaOverview(sample(), worktrees())) {
  await openOrca(value, { orca_terminal_read: ["$"], orca_files_list: fileRoot(), orca_files_ignored: fileRootIgnored, editor_settings: { autosaveMs: 100 }, ...fixtures });
  await selectProject("example-app");
  // The id keeps a repeated run from pressing the toggle twice.
  const once = onceId();
  await browser.waitUntil(() =>
    browser.execute(
      (id, toggle) => {
        const tab = document.querySelector<HTMLElement>('.orca-tabs [role="tab"][aria-selected="true"]');
        const button = document.querySelector<HTMLElement>(toggle);
        if (!tab || tab.getClientRects().length === 0 || !tab.checkVisibility({ checkVisibilityCSS: true }) || !button) return false;
        if (window.__e2e_once__(id)) button.click();
        return true;
      },
      once,
      FILES_TOGGLE,
    ),
  );
  await expect($("#orca-files")).toBeDisplayed();
}

export const focusBack = () => browser.execute(() => window.dispatchEvent(new Event("focus")));

export const doublePress = (path: string) =>
  browser.execute(
    (p, once) => {
      if (!window.__e2e_once__(once)) return;
      document.querySelector(`.orca-file[data-path="${p}"]`)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    },
    path,
    onceId(),
  );

export async function openOrcaFileWith(read: OrcaFileText, rows = 4) {
  await mock("orca_file_read", read);
  await browser.waitUntil(async () => (await count("#orca-files-tree .orca-file")) === rows, { timeoutMsg: `expected ${rows} of #orca-files-tree .orca-file` });
  await doublePress("a.rs");
  await waitForText(read.content);
}

export const openOrcaA = (content = "fn main() {}\n", signature = "sig-1", rows = 4) => openOrcaFileWith(fileText(content, signature), rows);

export const rightClickTab = (tab: string) =>
  browser.execute(
    (id, once) => {
      if (!window.__e2e_once__(once)) return;
      document.querySelector(`[data-tab="${id}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    },
    tab,
    onceId(),
  );

export const rightClickRow = (path: string) =>
  browser.execute(
    (p, once) => {
      if (!window.__e2e_once__(once)) return false;
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
      document.querySelector(`.orca-file[data-path="${p}"]`)!.dispatchEvent(event);
      return event.defaultPrevented;
    },
    path,
    onceId(),
  );

export const HERE = "/work/example-app";

export const markdown = (content: string) => fileText(content, "sig-1", "markdown");
export const parts = (body: string, front = ""): MarkdownParts => ({ front, body });
export const patched = (text: string): MarkdownPatchResult => ({ kind: "patched", text });
export const modeButton = (label: string) => $(`.orca-edit-mode[aria-label="${label}"]`);
export const rich = (selector: string) => textsOf(`.orca-edit-rich .ProseMirror ${selector}`);
export async function startMarkdown(content: string, body: string, front: string, patch: MarkdownPatchResult) {
  await mock("markdown_split", parts(body, front));
  await mock("markdown_patch", patch);
  await mock("orca_file_read", markdown(content));
  await waitForCount("#orca-files-tree .orca-file", 4);
  await doublePress("a.rs");
}
export async function openMarkdown(content: string, body = content, front = "") {
  await startMarkdown(content, body, front, patched(content));
  await waitForCount(".orca-edit-rich .ProseMirror", 1);
  await $('.orca-edit-rich .ProseMirror[contenteditable="true"]').waitForExist({ timeoutMsg: "the rich view was never editable" });
}

export const diffRow = (kind: OrcaDiffRow["kind"], old: number | null, nw: number | null): OrcaDiffRow => ({ kind, old, new: nw });
export const diffOfA = (): OrcaFileDiff => ({
  oldLines: ["fn main() {", "    old();", "}", "/* a", "b */"],
  newLines: ["fn main() {", "    new();", "    more();", "}", "/* a", "b */", "// tail"],
  side: [diffRow("same", 1, 1), diffRow("changed", 2, 2), diffRow("added", null, 3), diffRow("same", 3, 4), diffRow("same", 4, 5), diffRow("same", 5, 6), diffRow("added", null, 7)],
  inline: [diffRow("same", 1, 1), diffRow("removed", 2, null), diffRow("added", null, 2), diffRow("added", null, 3), diffRow("same", 3, 4), diffRow("same", 4, 5), diffRow("same", 5, 6), diffRow("added", null, 7)],
  changes: [
    { side: 1, inline: 1 },
    { side: 6, inline: 7 },
  ],
  language: "rust",
  highlight: "rust",
});
export const commitId = (n: number) => `${n.toString(16).padStart(7, "0")}${"b".repeat(33)}`;
export const commitOf = (n: number, subject = `Commit ${n}`): OrcaCommit => ({ id: commitId(n), shortId: commitId(n).slice(0, 7), subject, author: "Alice Example", timeMs: Date.UTC(2024, 9, 17, 12, 0), parents: n > 1 ? [commitId(n - 1)] : [] });
export const historyPage = (from: number, to: number, hasMore: boolean): OrcaCommitList => ({ commits: Array.from({ length: from - to + 1 }, (_, i) => commitOf(from - i)), hasMore, historyToken: "tok-1", historyChanged: false });
export const historyFileOf = (path: string, extra: Partial<OrcaCommitFile> = {}): OrcaCommitFile => ({ status: "modified", path, oldPath: null, added: 3, removed: 1, ...extra });
export const changedFiles = (files: OrcaCommitFile[], extra: Partial<OrcaCommitFiles> = {}): OrcaCommitFiles => ({ files, total: files.length, parentId: commitId(2), ...extra });
export const paneMode = (label: string) => $(`#orca-files-bar [aria-label="${label}"]`);
export const historyFixtures = (extra: Record<string, unknown> = {}) => ({
  orca_git_history: historyPage(3, 1, false),
  orca_commit_files: changedFiles([historyFileOf("src/a.rs"), historyFileOf("b.md", { status: "added", added: 10, removed: 0 })]),
  orca_commit_file_diff: diffOfA(),
  ...extra,
});
