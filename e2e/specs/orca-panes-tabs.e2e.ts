
import type { OrcaFileText } from "../../ts/bindings/OrcaFileText";
import type { PopoutTab } from "../../ts/bindings/PopoutTab";
import { callsOf, count, databaseCell, databaseProfile, databaseRecords, databaseTable, emitEvent, holds, logged, mock, mocks, onceId, orcaRow, orcaTerminal, orcaWorktree, rejects, release, sendPopout, sendStream, settle, textsOf, todoData, waitForCalls, waitForCard, waitForCount, waitForLog, CARDS } from "../support";
import { ANTIGRAVITY, antigravity, beside, CLAUDE, claudeAgent, claudeTab, filesToggle, finished, menuItems, noPane, openOrca, orcaOverview, pickItem, pickProject, pressPlus, reply, sample, SCRATCHPAD, selectedTab, selectProject, showAgain, streamList, TERMINAL, worktrees } from "../orca-support";

describe("orca: project tabs (A-57)", () => {
  const ptab = (repo: string) => `#orca-ptabs .orca-ptab[data-project="proj_${repo}"]`;
  const ptabNames = () => textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title");
  const selectedProjectTab = () => $('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title');
  const lastSaved = async () => ((await callsOf("orca_selection_set")) as { selection: { projectKey: string; environment: string | null; openProjects: { environment: string | null; projectKey: string }[] } | null }[]).at(-1)!.selection;
  const keysOf = (...repos: string[]) => repos.map((repo) => ({ environment: null, projectKey: `proj_${repo}` }));

  it("has no tab at the start, and a plus that opens the list of the projects", async () => {
    await openOrca();
    expect(await count("#orca-ptabs .orca-ptab:not([data-feature])")).toBe(0);
    await expect($("#orca-ptabs")).toHaveAttribute("role", "tablist");
    await expect($(".orca-pplus")).toHaveAttribute("aria-label", "プロジェクトを開く");
    await expect($(".orca-pplus")).toHaveAttribute("aria-haspopup", "menu");
  });

  it("opens a tab for each project that is selected, with its name, and selects the one that is pressed", async () => {
    await openOrca();
    await mock("orca_selection_set");
    await pickProject("example-app");
    await pickProject("example-api");
    expect(await ptabNames()).toEqual(["example-app", "example-api"]);
    await expect(selectedProjectTab()).toHaveText("example-api");
    await pickProject("example-app");
    expect(await ptabNames()).toEqual(["example-app", "example-api"]);
    await expect(selectedProjectTab()).toHaveText("example-app");
    expect(
      await browser.execute(() =>
        [...document.querySelectorAll<HTMLElement>("#orca-ptabs .orca-ptab .orca-ptab-counts .orca-status-count")].map((c) => [c.dataset.kind, c.textContent, c.querySelector<HTMLElement>(".orca-ic")?.dataset.status]),
      ),
    ).toEqual([
      ["working", "1", "working"],
      ["question", "1", "question"],
    ]);
    await $(`${ptab("example-api")} .orca-ptab-btn`).click();
    await expect(selectedProjectTab()).toHaveText("example-api");
    await expect($(`#orca-feed .orca-active[data-session="${claudeTab("example-api")}"]`)).toHaveAttribute("aria-pressed", "true");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Fix the parser"));
    expect(await lastSaved()).toEqual({ kind: "project", environment: null, projectKey: "proj_example-api", openProjects: keysOf("example-app", "example-api") });
  });

  it("opens the tab of a session that is pressed in the work list, and selects its tab", async () => {
    await openOrca();
    await $(`#orca-feed .orca-active[data-session="${claudeTab("example-api")}"]`).click();
    await expect(selectedProjectTab()).toHaveText("example-api");
    expect(await count("#orca-ptabs .orca-ptab:not([data-feature])")).toBe(1);
    await expect(selectedTab()).toBeDisplayed();
  });

  it("closes a tab with its button, selects the tab on its right (else its left), and clears the selection when none is left", async () => {
    await openOrca();
    await pickProject("example-app");
    await pickProject("example-api");
    await pickProject("example-lib");
    await mock("orca_selection_set");
    await $(`${ptab("example-app")} .orca-ptab-close`).click();
    expect(await ptabNames()).toEqual(["example-api", "example-lib"]);
    await expect(selectedProjectTab()).toHaveText("example-lib");
    expect(await lastSaved()).toEqual({ kind: "project", environment: null, projectKey: "proj_example-lib", openProjects: keysOf("example-api", "example-lib") });
    await $(`${ptab("example-lib")} .orca-ptab-close`).click();
    await expect(selectedProjectTab()).toHaveText("example-api");
    await expect($(`#orca-feed .orca-active[data-session="${claudeTab("example-api")}"]`)).toHaveAttribute("aria-pressed", "true");
    await $(`${ptab("example-api")} .orca-ptab-close`).click();
    expect(await count("#orca-ptabs .orca-ptab:not([data-feature])")).toBe(0);
    await expect($(".orca-empty")).toHaveText("プロジェクトを選んでください");
    expect(await lastSaved()).toBeNull();
  });

  // The driver's click focuses the button after the page's handler ran, which no real press does, so the press of the plus is the page's own.
  const PICKER = ".project-picker";
  const pressPlusOfTabs = () =>
    browser.execute((id) => {
      if (window.__e2e_once__(id)) document.querySelector<HTMLElement>(".orca-pplus")!.click();
    }, onceId());
  const pickerNames = () => textsOf(`${PICKER} .orca-project-name`);
  const pickerRow = (repo: string) => `${PICKER} .orca-project[data-key="proj_${repo}"]`;
  const pressRow = (repo: string) =>
    browser.execute(
      (id, selector) => {
        if (window.__e2e_once__(id)) document.querySelector<HTMLElement>(selector)!.click();
      },
      onceId(),
      pickerRow(repo),
    );
  const cursorOn = () => browser.execute((picker) => [...document.querySelectorAll<HTMLElement>(`${picker} .orca-project`)].filter((r) => r.dataset.cursor === "true").map((r) => r.dataset.key), PICKER);

  it("opens a project from the plus, picking a row of the projects, the open ones among them (#2402)", async () => {
    // A group is asked only for a project with a path, so example-web gets a worktree here; the list's own draw asks for it and an asked project is not asked again, so the mock is there before the screen is.
    await openOrca(orcaOverview(sample(), [...worktrees(), orcaWorktree("example-web", "main")]), { project_group_create: [] });
    await pickProject("example-app");
    await mock("orca_selection_set");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    expect(await count(`${PICKER} .orca-project`)).toBe(0);
    await $(`${PICKER} input`).setValue("example");
    expect(await pickerNames()).toEqual(["example-app", "example-web", "example-api", "example-lib"]);
    await pressRow("example-web");
    await expect($(PICKER)).toBeDisplayed();
    await $(`${PICKER} .picker-open`).click();
    await expect($(PICKER)).not.toExist();
    expect(await ptabNames()).toEqual(["example-app", "example-web"]);
    await expect(selectedProjectTab()).toHaveText("example-web");
    expect(await lastSaved()).toEqual({ kind: "project", environment: null, projectKey: "proj_example-web", openProjects: keysOf("example-app", "example-web") });
    const ofExampleWeb = async () => ((await callsOf("project_group_create")) as { name: string }[]).filter((c) => c.name === "example-web");
    await browser.waitUntil(async () => (await ofExampleWeb()).length >= 1, { timeoutMsg: "project_group_create was not called for example-web" });
    await settle();
    expect(await ofExampleWeb()).toEqual([{ name: "example-web", color: null, projects: [{ environment: null, path: "/work/example-web" }] }]);
  });

  it("draws the popup with the search field and project rows, not the dot and the tag of a menu", async () => {
    await openOrca();
    await pickProject("example-app");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    expect(await count(`${PICKER} .pdot`)).toBe(0);
    expect(await count(`${PICKER} .tag`)).toBe(0);
    expect(await count(`${PICKER} .picker-search > svg`)).toBe(1);
    expect(await count(`${PICKER} .picker-search > .icon-btn`)).toBe(1);
    await expect($(`${PICKER} .picker-search .icon-btn`)).not.toBeDisplayed();
    await $(`${PICKER} input`).setValue("example");
    const look = await browser.execute((picker) => {
      const style = (node: Element) => getComputedStyle(node);
      const row = document.querySelector<HTMLElement>(`${picker} .orca-project[data-key="proj_example-web"]`)!;
      const field = document.querySelector<HTMLElement>(`${picker} .picker-search`)!;
      return {
        rowClass: row.className,
        children: [...row.querySelector(".orca-project-main")!.children].map((c) => c.className),
        rowHeight: row.getBoundingClientRect().height,
        field: [field.getBoundingClientRect().height, style(field).borderRadius],
      };
    }, PICKER);
    expect(look.rowClass).toBe("orca-project");
    expect(look.children).toEqual(["picker-check", "orca-project-name"]);
    expect(look.rowHeight).toBeGreaterThan(0);
    expect(look.field).toEqual([32, "16px"]);
  });

  it("narrows the rows by the text with the matched letters in bold, clears it with its button, and says so when none matches", async () => {
    await openOrca();
    await pickProject("example-app");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await expect($(`${PICKER} input`)).toBeFocused();
    await expect($(`${PICKER} .picker-search .icon-btn`)).not.toBeDisplayed();
    await $(`${PICKER} input`).setValue("li");
    expect(await pickerNames()).toEqual(["example-lib"]);
    expect(await textsOf(`${PICKER} .orca-project-name b`)).toEqual(["li"]);
    await expect($(`${PICKER} .picker-search .icon-btn`)).toBeDisplayed();
    await $(`${PICKER} .picker-search .icon-btn`).click();
    expect(await pickerNames()).toEqual([]);
    await expect($(`${PICKER} input`)).toHaveValue("");
    await $(`${PICKER} input`).setValue("zzz");
    expect(await count(`${PICKER} .orca-project`)).toBe(0);
    await expect($(`${PICKER} .feed-empty`)).toHaveText("一致するプロジェクトがありません");
  });

  it("moves the row the keys are on with the arrows, picks it with Space, opens with Enter, and closes with Escape", async () => {
    await openOrca();
    await pickProject("example-app");
    await mock("orca_selection_set");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await $(`${PICKER} input`).setValue("example");
    expect(await cursorOn()).toEqual(["proj_example-app"]);
    await browser.keys("ArrowDown");
    expect(await cursorOn()).toEqual(["proj_example-web"]);
    await browser.keys("ArrowDown");
    await browser.keys("ArrowDown");
    expect(await cursorOn()).toEqual(["proj_example-lib"]);
    await browser.keys("ArrowUp");
    expect(await cursorOn()).toEqual(["proj_example-api"]);
    await browser.keys("Enter");
    await expect($(PICKER)).toBeDisplayed();
    await browser.keys(" ");
    await expect($(`${pickerRow("example-api")}`)).toHaveAttribute("aria-checked", "true");
    await browser.keys("Enter");
    await expect($(PICKER)).not.toExist();
    expect(await ptabNames()).toEqual(["example-app", "example-api"]);
    await expect(selectedProjectTab()).toHaveText("example-api");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await browser.keys("Escape");
    await expect($(PICKER)).not.toExist();
    expect(await ptabNames()).toEqual(["example-app", "example-api"]);
  });

  it("finds a project that is open, and opening it selects its tab and opens no second one (#2402)", async () => {
    await openOrca(orcaOverview([sample()[0], sample()[1]], worktrees()));
    await pickProject("example-app");
    await mock("orca_selection_set");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await $(`${PICKER} input`).setValue("api");
    await pressRow("example-api");
    await $(`${PICKER} .picker-open`).click();
    await expect($(PICKER)).not.toExist();
    await expect(selectedProjectTab()).toHaveText("example-api");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await $(`${PICKER} input`).setValue("app");
    expect(await pickerNames()).toEqual(["example-app"]);
    await pressRow("example-app");
    await $(`${PICKER} .picker-open`).click();
    await expect($(PICKER)).not.toExist();
    expect(await ptabNames()).toEqual(["example-app", "example-api"]);
    await expect(selectedProjectTab()).toHaveText("example-app");
  });

  it("marks a project that is open with 「開いている」 in the picker, and no other project (#2255)", async () => {
    await openOrca(orcaOverview([sample()[0], sample()[1]], worktrees()));
    await pickProject("example-app");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await $(`${PICKER} input`).setValue("example");
    const marks = async () =>
      browser.execute((picker) => [...document.querySelectorAll<HTMLElement>(`${picker} .orca-project`)].map((row) => [row.querySelector(".orca-project-name")!.textContent, row.querySelector(".picker-open-mark")?.textContent ?? null]).sort(), PICKER);
    expect(await marks()).toEqual([
      ["example-api", null],
      ["example-app", "開いている"],
    ]);
    await pressRow("example-api");
    await $(`${PICKER} .picker-open`).click();
    await expect($(PICKER)).not.toExist();
    await pressPlusOfTabs();
    await $(`${PICKER} input`).setValue("example");
    expect(await marks()).toEqual([
      ["example-api", "開いている"],
      ["example-app", "開いている"],
    ]);
  });

  it("draws the picker as a modal in the middle of the window over a dimmed screen, with no row for an empty field and its place fixed while a text is typed (A-57)", async () => {
    await openOrca();
    await pickProject("example-app");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    expect(await count(".menu-scrim")).toBe(1);
    expect(await count(`.menu-scrim > ${PICKER}`)).toBe(1);
    expect(await count(`${PICKER} .orca-project`)).toBe(0);
    expect(await count(`${PICKER} .feed-empty`)).toBe(0);
    const place = () =>
      browser.execute((picker) => {
        const box = document.querySelector(picker)!.getBoundingClientRect();
        return { top: Math.round(box.top), center: Math.round((box.left + box.right) / 2), width: Math.round(box.width), window: innerWidth, dimmed: getComputedStyle(document.querySelector(".menu-scrim")!).backgroundColor !== "rgba(0, 0, 0, 0)" };
      }, PICKER);
    const before = await place();
    expect(Math.abs(before.center - before.window / 2)).toBeLessThanOrEqual(1);
    expect(before.width).toBeLessThanOrEqual(880);
    expect(before.dimmed).toBe(true);
    await $(`${PICKER} input`).setValue("example");
    expect(await place()).toEqual(before);
  });

  it("shows up to 5 recent projects when empty, hides the heading while searching, keeps fixed height, and records opens (#2211)", async () => {
    const extraProjects = ["p1", "p2", "p3", "p4", "p5", "p6"].map((name) => ({ key: `proj_${name}`, name, status: "idle" as const, sessions: 0, atMs: 0 }));
    const data = orcaOverview(sample(), worktrees());
    data.projects.push(...extraProjects);
    const recorded = await mock("orca_project_recent_record", []);
    await openOrca(data, {
      orca_project_recent_get: ["p1", "p2", "p3", "p4", "p5", "p6"].map((name) => ({ environment: null, projectKey: `proj_${name}` })),
    });
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    const hBefore = await browser.execute((picker) => Math.round(document.querySelector(picker)!.getBoundingClientRect().height), PICKER);
    expect(hBefore).toBeGreaterThanOrEqual(400);
    await expect($(`${PICKER} .picker-sec-head`)).toHaveText("最近よく使うプロジェクト");
    expect(await textsOf(`${PICKER} .orca-project-name`)).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    await $(`${PICKER} input`).setValue("p6");
    expect(await count(`${PICKER} .picker-sec-head`)).toBe(0);
    expect(await textsOf(`${PICKER} .orca-project-name`)).toEqual(["p6"]);
    const hAfter = await browser.execute((picker) => Math.round(document.querySelector(picker)!.getBoundingClientRect().height), PICKER);
    expect(hAfter).toBe(hBefore);
    await $(`${PICKER} .orca-project[data-key="proj_p6"]`).click();
    await $(`${PICKER} .picker-open`).click();
    expect(await waitForCalls(recorded)).toEqual([{ environment: null, projectKey: "proj_p6" }]);
  });

  it("closes with a press on the dimmed screen around the modal, and not with a press inside it", async () => {
    await openOrca();
    await pickProject("example-app");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await $(`${PICKER} .picker-chosen-head`).click();
    await expect($(PICKER)).toBeDisplayed();
    const size = await $(".menu-scrim").getSize();
    // The offset is from the middle of the dimmed screen: its top left corner, which the modal does not reach.
    await $(".menu-scrim").click({ x: 10 - Math.round(size.width / 2), y: 10 - Math.round(size.height / 2) });
    await expect($(PICKER)).not.toExist();
    expect(await count(".menu-scrim")).toBe(0);
    expect(await ptabNames()).toEqual(["example-app"]);
  });

  it("gathers the projects picked on the right, in the order picked, takes one off with its cross or with its row, and names the group after the first (A-57)", async () => {
    await openOrca();
    await pickProject("example-app");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await expect($(`${PICKER} .picker-chosen-head`)).toHaveText("選んだプロジェクト（0）");
    await expect($(`${PICKER} .picker-open`)).toBeDisabled();
    await expect($(`${PICKER} .picker-group`)).not.toBeDisplayed();
    await $(`${PICKER} input`).setValue("example");
    await pressRow("example-web");
    expect(await textsOf(`${PICKER} .picker-chosen-name`)).toEqual(["example-web"]);
    await expect($(`${PICKER} .picker-open`)).toBeEnabled();
    await expect($(`${PICKER} .picker-group`)).not.toBeDisplayed();
    await pressRow("example-api");
    expect(await textsOf(`${PICKER} .picker-chosen-name`)).toEqual(["example-web", "example-api"]);
    await expect($(`${PICKER} .picker-chosen-head`)).toHaveText("選んだプロジェクト（2）");
    await expect($(pickerRow("example-web"))).toHaveAttribute("aria-checked", "true");
    await expect($(`${PICKER} .picker-group`)).toHaveText("グループ「example-web」");
    await $(`${PICKER} .picker-chosen-row[data-key="proj_example-web"] .icon-btn`).click();
    expect(await textsOf(`${PICKER} .picker-chosen-name`)).toEqual(["example-api"]);
    await expect($(pickerRow("example-web"))).toHaveAttribute("aria-checked", "false");
    await expect($(`${PICKER} .picker-group`)).not.toBeDisplayed();
    await pressRow("example-api");
    expect(await count(`${PICKER} .picker-chosen-row`)).toBe(0);
    await expect($(`${PICKER} .picker-open`)).toBeDisabled();
  });

  it("shows the add-project button at the bottom of the plus popup and opens the add-project dialog (A-38)", async () => {
    await openOrca();
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    const addBtn = $(`${PICKER} .project-picker-foot .project-picker-add`);
    await expect(addBtn).toBeDisplayed();
    await expect(addBtn).toHaveText("新しいプロジェクトを追加");
    await addBtn.click();
    await expect($(PICKER)).not.toExist();
    await expect($(".orca-add-pop")).toBeDisplayed();
  });

  it("draws the label and the chip of the saved environment on a row, as the list pane does", async () => {
    const rows = [orcaRow("studio-1", "main", "Done", { group: "done" }), orcaRow("studio-2", "main", "Done", { group: "done" })];
    const trees = [orcaWorktree("studio-1", "main"), orcaWorktree("studio-2", "main")];
    await openOrca(orcaOverview(rows, trees, { target: "Studio", environments: ["Studio"], local: beside([], []) }), { project_labels: [{ environment: "Studio", project: "proj_studio-2", text: "本番", color: "orange" }] });
    await pickProject("studio-1");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await $(`${PICKER} input`).setValue("studio-2");
    expect(await pickerNames()).toEqual(["studio-2"]);
    const [row] = await browser.execute((picker) => [...document.querySelectorAll<HTMLElement>(`${picker} .orca-project`)].map((r) => [[...r.querySelector(".orca-project-main")!.children].map((c) => c.className.split(" ")[0]), r.querySelector<HTMLElement>(".project-label")?.dataset.color, r.querySelector(".orca-env")?.textContent]), PICKER);
    expect(row).toEqual([["picker-check", "orca-project-name", "project-label", "orca-env"], "orange", "Studio"]);
  });

  it("shows the shortened path on the second line and in the chosen list, and narrows by path (#2378)", async () => {
    const workPath = "/Users/alice/workspace/work/dup-app";
    const privatePath = "/Users/alice/workspace/private/dup-app";
    const rows = [
      orcaRow("example-app", "main", "Done", { group: "done" }),
      orcaRow("dup-app", "main", "Done", { group: "done", path: workPath, projectKey: "proj_dup_work" }),
      orcaRow("dup-app", "main", "Done", { group: "done", path: privatePath, projectKey: "proj_dup_private" }),
    ];
    const trees = [
      orcaWorktree("example-app", "main"),
      orcaWorktree("dup-app", "main", { path: workPath, projectKey: "proj_dup_work", isMain: true }),
      orcaWorktree("dup-app", "main", { path: privatePath, projectKey: "proj_dup_private", isMain: true }),
    ];
    const projects = [
      { key: "proj_example-app", name: "example-app", status: "done" as const, sessions: 1, atMs: 0 },
      { key: "proj_dup_work", name: "dup-app", status: "done" as const, sessions: 1, atMs: 0 },
      { key: "proj_dup_private", name: "dup-app", status: "done" as const, sessions: 1, atMs: 0 },
    ];
    await openOrca(orcaOverview(rows, trees, { projects }));
    await pickProject("example-app");
    await pressPlusOfTabs();
    await expect($(PICKER)).toBeDisplayed();
    await $(`${PICKER} input`).setValue("dup");
    const paths = await browser.execute((picker) => [...document.querySelectorAll<HTMLElement>(`${picker} .orca-project-path`)].map((el) => [el.textContent, el.title]), PICKER);
    expect(paths).toEqual([
      ["~/workspace/work/dup-app", workPath],
      ["~/workspace/private/dup-app", privatePath],
    ]);
    await $(`${PICKER} input`).setValue("private");
    expect(await pickerNames()).toEqual(["dup-app"]);
    expect(await textsOf(`${PICKER} .orca-project-path b`)).toEqual(["private"]);
    await $(`${PICKER} .orca-project[data-key="proj_dup_private"]`).click();
    const chosenPath = await browser.execute((picker) => {
      const el = document.querySelector<HTMLElement>(`${picker} .picker-chosen-row .picker-chosen-path`);
      return el ? [el.textContent, el.title] : null;
    }, PICKER);
    expect(chosenPath).toEqual(["~/workspace/private/dup-app", privatePath]);
  });

  it("restores the tabs that were open and the one that was selected, and reads a file of an older version as one tab", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_selection_get: { kind: "project", environment: null, projectKey: "proj_example-api", openProjects: keysOf("example-app", "example-api", "example-lib") } });
    await expect(selectedProjectTab()).toHaveText("example-api");
    expect(await ptabNames()).toEqual(["example-app", "example-api", "example-lib"]);
    await openOrca(orcaOverview(sample(), worktrees()), { orca_selection_get: { kind: "project", environment: null, projectKey: "proj_example-api" } });
    await expect(selectedProjectTab()).toHaveText("example-api");
    expect(await ptabNames()).toEqual(["example-api"]);
  });

  it("drops a tab whose project the list no longer holds", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_selection_get: { kind: "project", environment: null, projectKey: "proj_example-api", openProjects: [...keysOf("example-app"), { environment: null, projectKey: "proj_gone" }, ...keysOf("example-api")] } });
    await expect(selectedProjectTab()).toHaveText("example-api");
    expect(await ptabNames()).toEqual(["example-app", "example-api"]);
  });

  it("keeps saved openProjects when another project is selected before the saved selection or its environment has loaded (#2448)", async () => {
    const studioOnly = { target: "Studio", environments: ["Studio"], local: beside(sample(), worktrees()) };
    const saved = {
      kind: "project",
      environment: "Studio",
      projectKey: "proj_studio-1",
      openProjects: [{ environment: "Studio", projectKey: "proj_studio-1" }, ...keysOf("example-app")],
    };
    await openOrca(orcaOverview([], [], studioOnly), { orca_selection_get: holds });
    await waitForCalls("orca_selection_get");
    await pickProject("example-api");
    await settle();
    expect(await callsOf("orca_selection_set")).toEqual([]);
    await release("orca_selection_get", saved);
    await waitForCalls("orca_selection_set");
    expect(await lastSaved()).toEqual({
      kind: "project",
      environment: null,
      projectKey: "proj_example-api",
      openProjects: [{ environment: "Studio", projectKey: "proj_studio-1" }, ...keysOf("example-app", "example-api")],
    });
    expect(await ptabNames()).toEqual(["example-app", "example-api"]);
    await pickProject("example-lib");
    await waitForCalls("orca_selection_set", 2);
    expect(await lastSaved()).toEqual({
      kind: "project",
      environment: null,
      projectKey: "proj_example-lib",
      openProjects: [{ environment: "Studio", projectKey: "proj_studio-1" }, ...keysOf("example-app", "example-api", "example-lib")],
    });
  });

  it("restores and draws saved openProjects tabs even when saved.projectKey is not in the list at startup (#2448)", async () => {
    const saved = { kind: "project", environment: null, projectKey: "proj_gone", openProjects: keysOf("example-app", "example-api") };
    await openOrca(orcaOverview(sample(), worktrees()), { orca_selection_get: holds });
    await waitForCalls("orca_selection_get");
    await waitForCount("#orca-feed .orca-active", 3);
    expect(await ptabNames()).toEqual([]);
    await release("orca_selection_get", saved);
    await waitForCount("#orca-ptabs .orca-ptab:not([data-feature])", 2);
    expect(await ptabNames()).toEqual(["example-app", "example-api"]);
  });

  it("keeps non-selected openProjects when an environment temporarily returns ready with an empty project list (#2448)", async () => {
    const studioOnly = { target: "Studio", environments: ["Studio"], local: beside(sample(), worktrees()) };
    await openOrca(orcaOverview([], [], studioOnly), {
      orca_selection_get: {
        kind: "project",
        environment: "Studio",
        projectKey: "proj_studio-1",
        openProjects: [{ environment: "Studio", projectKey: "proj_studio-1" }, { environment: "Studio", projectKey: "proj_studio-2" }, ...keysOf("example-app")],
      },
    });
    await waitForCalls("orca_stream_open");
    await sendStream(streamList([finished("studio-1"), finished("studio-2")], [orcaWorktree("studio-1", "main"), orcaWorktree("studio-2", "main")]));
    await waitForCount("#orca-ptabs .orca-ptab:not([data-feature])", 3);
    expect(await ptabNames()).toEqual(["studio-1", "studio-2", "example-app"]);
    const saved = await mock("orca_selection_set");
    await sendStream(streamList([], []));
    await settle();
    expect(await callsOf(saved)).toEqual([]);
    await sendStream(streamList([finished("studio-1"), finished("studio-2")], [orcaWorktree("studio-1", "main"), orcaWorktree("studio-2", "main")]));
    await waitForCount("#orca-ptabs .orca-ptab:not([data-feature])", 3);
    expect(await ptabNames()).toEqual(["studio-1", "studio-2", "example-app"]);
  });

  it("puts group tools at the right end of the upper row, session tabs in the second row, and pane tools directly under the tab bar (#1972)", async () => {
    await openOrca();
    await pickProject("example-app");
    // The driver hands a DOMRect over with no field, so the boxes are read as plain numbers.
    const rows = () =>
      browser.execute(() => {
        const r = (selector: string) => {
          const b = document.querySelector(selector)!.getBoundingClientRect();
          return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
        };
        return { projects: r("#orca-ptabbar"), tabs: r(".orca-tabbar"), plus: r(".orca-pplus"), rail: r("#orca-rail"), paneTools: r(".orca-pane-tools"), work: r("#orca-work"), session: r("#orca-session") };
      });
    const closed = await rows();
    expect(closed.projects.left).toBe(closed.session.left);
    expect(closed.projects.right).toBe(closed.session.right);
    expect(closed.plus.bottom).toBeLessThanOrEqual(closed.projects.bottom);
    expect(closed.rail.top).toBe(closed.projects.bottom);
    expect(closed.rail.right).toBeCloseTo(closed.session.right, 0);
    expect(closed.tabs.top).toBe(closed.projects.bottom);
    expect(closed.paneTools.top).toBeCloseTo(closed.tabs.bottom, 0);
    expect(closed.work.top).toBe(closed.projects.bottom);
    await filesToggle().click();
    await expect($("#orca-files")).toBeDisplayed();
    const open = await browser.execute(() => {
      const r = (selector: string) => {
        const b = document.querySelector(selector)!.getBoundingClientRect();
        return { right: b.right, top: b.top, bottom: b.bottom };
      };
      return { projects: r("#orca-ptabbar"), tabs: r(".orca-tabbar"), files: r("#orca-files") };
    });
    expect(open.projects.right).toBe(closed.projects.right);
    expect(open.files.top).toBe(open.tabs.top);
    expect(open.files.top).toBe(open.projects.bottom);
  });
});

describe("orca: the groups of the projects (A-58)", () => {
  const repos = ["example-app", "example-api", "example-web", "example-lib"];
  const all = () => orcaOverview(sample(), repos.map((repo) => orcaWorktree(repo, "main")));
  const group = (name: string, color: string, ...members: string[]) => ({ name, color, projects: members.map((repo) => ({ environment: null, path: `/work/${repo}` })) });
  const GROUPS = [group("feature-dev", "blue", "example-app", "example-api"), group("bugfix", "purple", "example-lib")];
  const open = async (...order: string[]) => {
    for (const repo of order) await selectProject(repo);
  };
  const strip = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#orca-ptabs > .orca-ptab:not([data-feature])")].map((n) => ({
        group: n.dataset.group ?? null,
        project: n.dataset.project ?? null,
        color: n.dataset.groupColor ?? null,
        title: n.querySelector(".orca-ptab-title")!.textContent,
        counts: [...n.querySelectorAll<HTMLElement>(".orca-ptab-counts .orca-status-count")].map((c) => [c.dataset.kind, c.textContent]),
        selected: n.querySelector(".orca-ptab-btn")!.getAttribute("aria-selected"),
        hasDot: n.querySelector(".orca-ptab-dot") !== null,
      })),
    );
  const styleOf = (selector: string, property: string) => browser.execute((s, p) => (getComputedStyle(document.querySelector(s)!) as unknown as Record<string, string>)[p], selector, property);

  it("merges a group's projects into one group tab at the place of its first open project, and draws ungrouped projects as single-project group tabs", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-web", "example-api", "example-lib");
    expect(await strip()).toEqual([
      { group: "feature-dev", project: null, color: "blue", title: "feature-dev", counts: [["working", "1"], ["question", "1"]], selected: "false", hasDot: true },
      { group: null, project: "proj_example-web", color: null, title: "example-web", counts: [], selected: "false", hasDot: true },
      { group: "bugfix", project: null, color: "purple", title: "bugfix", counts: [["stopped", "1"]], selected: "true", hasDot: true },
    ]);
    await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("bugfix");
    expect(await count("#orca-ptabs .orca-ptab:not([data-feature])")).toBe(3);
  });

  it("colors persisted group tabs and their dots in the group color, and leaves ungrouped tabs neutral", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-web", "example-lib");
    expect(await styleOf('.orca-ptab[data-group="feature-dev"] .orca-ptab-dot', "backgroundColor")).toBe("rgb(37, 99, 235)");
    expect(await styleOf('.orca-ptab[data-group="feature-dev"]', "color")).toBe("rgb(29, 78, 216)");
    expect(await styleOf('.orca-ptab[data-group="bugfix"] .orca-ptab-dot', "backgroundColor")).toBe("rgb(124, 58, 237)");
    expect(await styleOf('.orca-ptab[data-group="bugfix"]', "backgroundColor")).toBe("rgb(245, 243, 255)");
    expect(await styleOf('.orca-ptab[data-project="proj_example-web"]', "color")).not.toBe("rgb(29, 78, 216)");
  });

  it("returns to the last selected project in a group when its group tab is clicked", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-api", "example-web");
    const saved = await mock("orca_selection_set");
    await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn').click();
    await waitForCalls(saved, 1);
    expect(((await callsOf(saved)) as { selection: { projectKey: string } }[]).at(-1)!.selection.projectKey).toBe("proj_example-api");
    await $(`#orca-feed .orca-active[data-session="${claudeTab("example-app")}"]`).click();
    await open("example-web");
    const before = (await callsOf(saved)).length;
    await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn').click();
    await waitForCalls(saved, before + 1);
    expect(((await callsOf(saved)) as { selection: { projectKey: string } }[]).at(-1)!.selection.projectKey).toBe("proj_example-app");
  });

  it("closes all open projects of a group tab when its close button is pressed and selects the right group tab, else the left", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-api", "example-web", "example-lib");
    await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn').click();
    await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-close').click();
    expect(await ptabNamesOf()).toEqual(["example-web", "bugfix"]);
    await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("example-web");
    await $('.orca-ptab[data-group="bugfix"] .orca-ptab-btn').click();
    await $('.orca-ptab[data-group="bugfix"] .orca-ptab-close').click();
    expect(await ptabNamesOf()).toEqual(["example-web"]);
    await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("example-web");
  });

  it("closes the projects of a group tab whose list is not read yet too, so that the tab does not come back when the list is read (#1997)", async () => {
    const stack = { name: "stack", color: "blue", projects: [{ environment: "Studio", path: "/work/studio-1" }, { environment: null, path: "/work/mac-1" }] };
    const studioOnly = { target: "Studio", environments: ["Studio"] };
    const studioRead = (local: ReturnType<typeof beside>) => orcaOverview([finished("studio-1")], [orcaWorktree("studio-1", "main")], { ...studioOnly, local });
    await openOrca(studioRead({ ...beside([], []), state: "failed", message: "Orca is busy" }), {
      project_groups: [stack],
      orca_selection_get: { kind: "project", environment: "Studio", projectKey: "proj_studio-1", openProjects: [{ environment: "Studio", projectKey: "proj_studio-1" }, { environment: null, projectKey: "proj_mac-1" }] },
    });
    await waitForCount("#orca-ptabs .orca-ptab:not([data-feature])", 1);
    expect(await ptabNamesOf()).toEqual(["stack"]);
    const saved = await mock("orca_selection_set");
    // The group stays in the file when its dissolving is refused, so the closed tab's mark is what keeps mac-1 from coming back.
    await mock("project_group_delete", rejects("project-groups.json を書けません"));
    await $('.orca-ptab[data-group="stack"] .orca-ptab-close').click();
    await waitForCount("#orca-ptabs .orca-ptab:not([data-feature])", 0);
    await mock("orca_overview", studioRead(beside([finished("mac-1")], [orcaWorktree("mac-1", "main")])));
    await showAgain();
    await browser.waitUntil(async () => {
      const last = (await callsOf(saved)).at(-1) as { selection: { openProjects: unknown[] } | null } | undefined;
      return last !== undefined && (last.selection?.openProjects.length ?? 0) === 0;
    });
    expect(await count("#orca-ptabs .orca-ptab:not([data-feature])")).toBe(0);
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("-");
    expect(await textsOf(".project-picker .orca-project-name")).toEqual(expect.arrayContaining(["studio-1", "mac-1"]));
  });

  it("dissolves the group when its tab is closed with the close button (A-58)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-api", "example-web", "example-lib");
    const del = await mock("project_group_delete", [group("bugfix", "purple", "example-lib")]);
    await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-close').click();
    expect(await waitForCalls(del, 1)).toEqual([{ name: "feature-dev" }]);
    await browser.waitUntil(async () => (await ptabNamesOf()).join() === "example-web,bugfix");
    expect(await count(CARDS)).toBe(0);
  });

  it("dissolves the group when its tab is closed from the right-click menu (A-58)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-api", "example-lib");
    const del = await mock("project_group_delete", [group("feature-dev", "blue", "example-app", "example-api")]);
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="bugfix"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
    await pickItem("閉じる");
    expect(await waitForCalls(del, 1)).toEqual([{ name: "bugfix" }]);
    await browser.waitUntil(async () => (await ptabNamesOf()).join() === "feature-dev");
  });

  it("dissolves no group when a tab of no group is closed (A-58)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-web");
    const del = await mock("project_group_delete", GROUPS);
    await $('.orca-ptab[data-project="proj_example-web"] .orca-ptab-close').click();
    await browser.waitUntil(async () => (await ptabNamesOf()).join() === "feature-dev");
    await settle();
    expect(await callsOf(del)).toEqual([]);
  });

  it("makes a group named after the project when a project opens as a tab, and draws the tab as the group's (A-58, #2158)", async () => {
    await openOrca(all(), { project_groups: [] });
    await waitForCount("#orca-feed .orca-active", 3);
    const create = await mock("project_group_create", [group("example-web", "blue", "example-web")]);
    await open("example-web");
    expect(await waitForCalls(create)).toEqual([{ name: "example-web", color: null, projects: [{ environment: null, path: "/work/example-web" }] }]);
    expect(await strip()).toEqual([{ group: "example-web", project: null, color: "blue", title: "example-web", counts: [], selected: "true", hasDot: true }]);
    await settle();
    expect(await callsOf(create)).toHaveLength(1);
  });

  it("makes a group for each project that has a session and no group, and draws no 「グループなし」 once they are made (A-58, #2158)", async () => {
    const made = [group("example-app", "blue", "example-app"), group("example-api", "purple", "example-api"), group("example-lib", "green", "example-lib")];
    await openOrca(all(), { project_groups: [], project_group_create: made });
    const calls = (await waitForCalls("project_group_create", 3)) as { name: string; color: null; projects: { environment: null; path: string }[] }[];
    expect(calls.map((c) => c.name).sort()).toEqual(["example-api", "example-app", "example-lib"]);
    expect(calls.find((c) => c.name === "example-app")).toEqual({ name: "example-app", color: null, projects: [{ environment: null, path: "/work/example-app" }] });
    await waitForCount("#orca-feed .orca-active-group", 3);
    expect(await textsOf("#orca-feed .orca-active-group-name")).toEqual(["example-api", "example-app", "example-lib"]);
    expect(await count("#orca-feed .orca-active-solo-head")).toBe(0);
  });

  it("does not call project_group_create before the initial project_groups load completes (#2448)", async () => {
    const partial = [group("feature-dev", "blue", "example-app", "example-api")];
    const completed = [...partial, group("example-lib", "purple", "example-lib")];
    await openOrca(all(), { project_groups: holds, project_group_create: completed });
    await waitForCalls("project_groups");
    await waitForCount("#orca-feed .orca-active", 3);
    await settle();
    expect(await callsOf("project_group_create")).toEqual([]);
    await release("project_groups", partial);
    const calls = (await waitForCalls("project_group_create", 1)) as { name: string }[];
    expect(calls.map((c) => c.name)).toEqual(["example-lib"]);
    await waitForCount("#orca-feed .orca-active-group", 2);
  });

  it("makes the groups again for the sessions of a tab that was closed and its group dissolved (A-58, #2158)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app");
    await waitForCount("#orca-feed .orca-active", 3);
    const del = await mock("project_group_delete", [group("bugfix", "purple", "example-lib")]);
    const create = await mock("project_group_create", [group("bugfix", "purple", "example-lib"), group("example-app", "blue", "example-app"), group("example-api", "green", "example-api")]);
    await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-close').click();
    await waitForCalls(del, 1);
    const calls = (await waitForCalls(create, 2)) as { name: string }[];
    expect(calls.map((c) => c.name).sort()).toEqual(["example-api", "example-app"]);
    await waitForCount("#orca-feed .orca-active-group", 3);
    expect(await textsOf("#orca-feed .orca-active-group-name")).toEqual(["bugfix", "example-api", "example-app"]);
    expect(await count("#orca-feed .orca-active-solo-head")).toBe(0);
    await settle();
    expect(await callsOf(create)).toHaveLength(2);
  });

  it("shows the failure of a request for a group on a card, keeps the sessions under 「グループなし」 and asks again only when the screen is shown again (A-58, #2158)", async () => {
    await openOrca(all(), { project_groups: [group("feature-dev", "blue", "example-app")], project_group_create: rejects("グループは 32 個までです") });
    await waitForCalls("project_group_create", 2);
    await waitForCard("グループは 32 個までです");
    await waitForCount("#orca-feed .orca-active-solo-head", 1);
    await settle();
    expect(await callsOf("project_group_create")).toHaveLength(2);
    await showAgain();
    await waitForCalls("project_group_create", 4);
    await settle();
    expect(await callsOf("project_group_create")).toHaveLength(4);
  });

  it("shows a failure card and keeps the tab closed when dissolving the group fails (A-58, A-28)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-lib");
    const del = await mock("project_group_delete", rejects("project-groups.json を書けません"));
    await $('.orca-ptab[data-group="bugfix"] .orca-ptab-close').click();
    await waitForCalls(del, 1);
    await waitForCard("project-groups.json を書けません");
    expect(await ptabNamesOf()).toEqual(["feature-dev"]);
  });

  it("edits a persisted group tab's name and color via double-click and right-click popup", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app");
    const updated = [group("renamed-dev", "green", "example-app", "example-api"), group("bugfix", "purple", "example-lib")];
    const update = await mock("project_group_update", updated);
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), onceId());
    await expect($(".project-group-pop")).toBeDisplayed();
    await expect($(".project-group-input")).toHaveValue("feature-dev");
    await $('.project-group-swatch[data-group-color="green"]').click();
    await $(".project-group-input").setValue("renamed-dev");
    await browser.keys("Enter");
    await expect($(".project-group-pop")).not.toExist();
    expect(await callsOf(update)).toEqual([{ name: "feature-dev", newName: "renamed-dev", color: "green" }]);
    expect(await ptabNamesOf()).toEqual(["renamed-dev"]);
    expect(await styleOf('.orca-ptab[data-group="renamed-dev"] .orca-ptab-dot', "backgroundColor")).toBe("rgb(22, 163, 74)");
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="renamed-dev"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
    await pickItem("グループを編集");
    await expect($(".project-group-pop")).toBeDisplayed();
    await browser.keys("Escape");
    await expect($(".project-group-pop")).not.toExist();
  });

  it("turns an ungrouped single-project tab into a persistent group when edited", async () => {
    await openOrca(all(), { project_groups: [] });
    await open("example-web");
    const created = [group("web-work", "teal", "example-web")];
    const create = await mock("project_group_create", created);
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-project="proj_example-web"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), onceId());
    await expect($(".project-group-pop")).toBeDisplayed();
    await expect($(".project-group-input")).toHaveValue("example-web");
    await $('.project-group-swatch[data-group-color="teal"]').click();
    await $(".project-group-input").setValue("web-work");
    await $(".project-group-actions .primary").click();
    await expect($(".project-group-pop")).not.toExist();
    expect(await callsOf(create)).toEqual([{ name: "web-work", color: "teal", projects: [{ environment: null, path: "/work/example-web" }] }]);
    expect(await strip()).toEqual([{ group: "web-work", project: null, color: "teal", title: "web-work", counts: [], selected: "true", hasDot: true }]);
  });

  it("draws the dot before the name and the name of the group after it in the project picker, and nothing on a project of no group", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await waitForCount("#orca-feed .orca-active", 3);
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("example");
    const rows = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>(".project-picker .orca-project")].map((row) => [row.querySelector(".orca-project-name")!.textContent, [...row.querySelector(".orca-project-main")!.children].map((c) => c.className.split(" ")[0]), row.querySelector<HTMLElement>(".orca-group-chip")?.textContent ?? null, row.querySelector<HTMLElement>(".orca-group-dot")?.dataset.groupColor ?? null]),
    );
    expect(rows.find((r) => r[0] === "example-app")).toEqual(["example-app", ["picker-check", "orca-group-dot", "orca-project-name", "orca-group-chip"], "feature-dev", "blue"]);
    expect(rows.find((r) => r[0] === "example-lib")).toEqual(["example-lib", ["picker-check", "orca-group-dot", "orca-project-name", "orca-group-chip"], "bugfix", "purple"]);
    expect(rows.find((r) => r[0] === "example-web")).toEqual(["example-web", ["picker-check", "orca-project-name"], null, null]);
  });

  it("opens the projects picked in the plus as one group tab named after the first, and selects the first (A-57)", async () => {
    await openOrca(all(), { project_groups: [] });
    await waitForCount("#orca-feed .orca-active", 3);
    const created = await mock("project_group_create", [group("example-web", "blue", "example-web", "example-lib")]);
    await mock("orca_selection_set");
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("example");
    await $('.project-picker .orca-project[data-key="proj_example-web"]').click();
    await $('.project-picker .orca-project[data-key="proj_example-lib"]').click();
    await expect($(".project-picker .picker-group")).toHaveText("グループ「example-web」");
    await $(".project-picker .picker-open").click();
    await expect($(".project-picker")).not.toExist();
    expect(await waitForCalls(created)).toEqual([
      {
        name: "example-web",
        color: null,
        projects: [
          { environment: null, path: "/work/example-web" },
          { environment: null, path: "/work/example-lib" },
        ],
      },
    ]);
    expect((await strip()).map((t) => [t.group, t.project, t.selected])).toEqual([["example-web", null, "true"]]);
    expect(await count("#orca-ptabs .orca-ptab:not([data-feature])")).toBe(1);
  });

  it("numbers the name of the group of the projects picked when a group has the name of the first", async () => {
    await openOrca(all(), { project_groups: [group("example-web", "blue", "example-api")] });
    await waitForCount("#orca-feed .orca-active", 3);
    const created = await mock("project_group_create", [group("example-web", "blue", "example-api"), group("example-web 2", "purple", "example-web", "example-lib")]);
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("example");
    await $('.project-picker .orca-project[data-key="proj_example-web"]').click();
    await $('.project-picker .orca-project[data-key="proj_example-lib"]').click();
    await expect($(".project-picker .picker-group")).toHaveText("グループ「example-web 2」");
    await $(".project-picker .picker-open").click();
    await expect($(".project-picker")).not.toExist();
    const calls = (await waitForCalls(created)) as { name: string }[];
    expect(calls.map((c) => c.name)).toEqual(["example-web 2"]);
  });

  describe("「別ウィンドウで開く」 of the picker (A-46, A-57, #2321)", () => {
    const pickWeb = async (...repos: string[]) => {
      await $("#orca-ptabbar .orca-pplus").click();
      await expect($(".project-picker")).toBeDisplayed();
      await expect($(".project-picker .picker-popout")).toBeDisabled();
      await $(".project-picker input").setValue("example");
      for (const repo of repos) await $(`.project-picker .orca-project[data-key="proj_${repo}"]`).click();
      await expect($(".project-picker .picker-popout")).toBeEnabled();
    };
    const groupOf = (tab: PopoutTab) => {
      if (tab.content.kind !== "group") throw new Error(`not a group tab: ${tab.content.kind}`);
      return tab.content;
    };

    it("opens one project picked and then pops its group tab out, leaving the upper row without it", async () => {
      await openOrca(all(), { project_groups: [] });
      await waitForCount("#orca-feed .orca-active", 3);
      await mock("project_group_create", [group("example-web", "blue", "example-web")]);
      await mock("orca_selection_set");
      const opened = await mock("orca_popout_open", "tab-1");
      await pickWeb("example-web");
      await expect($(".project-picker .picker-popout")).toHaveText("別ウィンドウで開く");
      await $(".project-picker .picker-popout").click();
      await expect($(".project-picker")).not.toExist();
      const calls = (await waitForCalls(opened)) as { tab: PopoutTab }[];
      expect(calls).toHaveLength(1);
      expect(groupOf(calls[0].tab).projects).toEqual([{ environment: null, projectKey: "proj_example-web" }]);
      await browser.waitUntil(async () => (await strip()).length === 0, { timeoutMsg: "the group tab never left the strip" });
    });

    it("makes the group of two projects picked and pops that group tab out", async () => {
      await openOrca(all(), { project_groups: [] });
      await waitForCount("#orca-feed .orca-active", 3);
      const created = await mock("project_group_create", [group("example-web", "blue", "example-web", "example-lib")]);
      await mock("orca_selection_set");
      const opened = await mock("orca_popout_open", "tab-1");
      await pickWeb("example-web", "example-lib");
      await $(".project-picker .picker-popout").click();
      await expect($(".project-picker")).not.toExist();
      expect(await waitForCalls(created)).toHaveLength(1);
      const [sent] = (await waitForCalls(opened)) as { tab: PopoutTab }[];
      const content = groupOf(sent.tab);
      expect(content.groupName).toBe("example-web");
      expect(content.projects.map((p) => p.projectKey).sort()).toEqual(["proj_example-lib", "proj_example-web"]);
      await browser.waitUntil(async () => (await strip()).length === 0, { timeoutMsg: "the group tab never left the strip" });
    });

    it("opens no window when the group of the projects picked cannot be made", async () => {
      await openOrca(all(), { project_groups: [] });
      await waitForCount("#orca-feed .orca-active", 3);
      await mock("project_group_create", rejects("グループを作れません: test"));
      const opened = await mock("orca_popout_open", "tab-1");
      await pickWeb("example-web", "example-lib");
      await $(".project-picker .picker-popout").click();
      await expect($(".project-picker")).not.toExist();
      await waitForCard("グループを作れません: test");
      expect(await callsOf(opened)).toEqual([]);
    });

    it("opens no window with 「開く」", async () => {
      await openOrca(all(), { project_groups: [] });
      await waitForCount("#orca-feed .orca-active", 3);
      await mock("project_group_create", [group("example-web", "blue", "example-web")]);
      await mock("orca_selection_set");
      const opened = await mock("orca_popout_open", "tab-1");
      await pickWeb("example-web");
      await $(".project-picker .picker-open").click();
      await expect($(".project-picker")).not.toExist();
      await browser.waitUntil(async () => (await strip()).length === 1);
      expect(await callsOf(opened)).toEqual([]);
    });
  });

  const MODAL = ".project-picker";
  const withTwo = () => orcaOverview(sample(), [orcaWorktree("example-app", "main"), orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" }), ...["example-api", "example-web", "example-lib"].map((repo) => orcaWorktree(repo, "main"))]);
  const INSTALLED = { project_groups: [], orca_agents_installed: [claudeAgent, antigravity] };
  const rowOf = (repo: string) => `${MODAL} .picker-chosen-row[data-key="proj_${repo}"]`;
  const kindOf = (repo: string, kind: string) => $(`${rowOf(repo)} .picker-kind[data-kind="${kind}"]`);
  const allKind = (kind: string) => $(`${MODAL} .picker-all .picker-kind[data-kind="${kind}"]`);
  const pickIn = async (...repos: string[]) => {
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(MODAL)).toBeDisplayed();
    await $(`${MODAL} input`).setValue("example");
    for (const repo of repos) {
      await $(`${MODAL} .orca-project[data-key="proj_${repo}"]`).click();
      await browser.waitUntil(async () => (await count(`${rowOf(repo)} .picker-kind`)) === 4);
    }
  };
  const pressed = (button: ReturnType<typeof kindOf>) => button.getAttribute("aria-pressed");
  const MADE = { relative: ".orca/scratchpad/memo.md", existed: false };
  const EMPTY: OrcaFileText = { content: "", crlf: false, signature: "sig-s", language: "plaintext" };

  it("draws the toggles of a row: Claude and the other AI CLIs of its place, the terminal and the scratchpad, none pressed, and 「すべて」 above the rows", async () => {
    await openOrca(withTwo(), INSTALLED);
    await pickIn("example-web");
    expect(await textsOf(`${rowOf("example-web")} .picker-kind`)).toEqual(["Claude", "Antigravity", "ターミナル", "スクラッチパッド"]);
    expect(await browser.execute((row) => [...document.querySelectorAll<HTMLElement>(`${row} .picker-kind`)].map((b) => [b.dataset.kind, b.getAttribute("aria-pressed")]), rowOf("example-web"))).toEqual([
      ["claude", "false"],
      ["agent:antigravity", "false"],
      ["terminal", "false"],
      ["scratchpad", "false"],
    ]);
    expect(await textsOf(`${MODAL} .picker-all .picker-all-label`)).toEqual(["すべて"]);
    expect(await textsOf(`${MODAL} .picker-all .picker-kind`)).toEqual(["Claude", "Antigravity", "ターミナル", "スクラッチパッド"]);
    expect(await count(`${rowOf("example-web")} .picker-worktree`)).toBe(0);
  });

  it("sets a kind on every row with a toggle of 「すべて」, and 「すべて」 is pressed only while every row has it", async () => {
    await openOrca(withTwo(), INSTALLED);
    await pickIn("example-web", "example-api");
    await allKind("terminal").click();
    expect([await pressed(kindOf("example-web", "terminal")), await pressed(kindOf("example-api", "terminal")), await pressed(allKind("terminal"))]).toEqual(["true", "true", "true"]);
    expect([await pressed(kindOf("example-web", "claude")), await pressed(allKind("claude"))]).toEqual(["false", "false"]);
    await kindOf("example-web", "terminal").click();
    expect([await pressed(kindOf("example-web", "terminal")), await pressed(kindOf("example-api", "terminal")), await pressed(allKind("terminal"))]).toEqual(["false", "true", "false"]);
    await allKind("terminal").click();
    expect([await pressed(kindOf("example-web", "terminal")), await pressed(kindOf("example-api", "terminal")), await pressed(allKind("terminal"))]).toEqual(["true", "true", "true"]);
    await allKind("terminal").click();
    expect([await pressed(kindOf("example-web", "terminal")), await pressed(kindOf("example-api", "terminal")), await pressed(allKind("terminal"))]).toEqual(["false", "false", "false"]);
    await kindOf("example-web", "claude").click();
    await $(`${rowOf("example-web")} .icon-btn`).click();
    await $(`${MODAL} .orca-project[data-key="proj_example-web"]`).click();
    await browser.waitUntil(async () => (await count(`${rowOf("example-web")} .picker-kind`)) === 4);
    expect(await pressed(kindOf("example-web", "claude"))).toBe("false");
  });

  it("has the choice of the worktree in the row of a project with two or more, the first of Orca's list at first, and starts in the one chosen", async () => {
    await openOrca(withTwo(), INSTALLED);
    await waitForCount("#orca-feed .orca-active", 3);
    const [create] = await mocks({
      orca_terminal_create: noPane,
      project_group_create: [group("example-app", "blue", "example-app", "example-web")],
      orca_selection_set: null,
    });
    await pickIn("example-app", "example-web");
    expect(await textsOf(`${rowOf("example-app")} .picker-worktree option`)).toEqual(["example-app ・ main", "example-app ・ feat/b"]);
    await expect($(`${rowOf("example-app")} .picker-worktree`)).toHaveValue("/work/example-app");
    expect(await count(`${rowOf("example-web")} .picker-worktree`)).toBe(0);
    await browser.execute((row) => {
      const select = document.querySelector<HTMLSelectElement>(`${row} .picker-worktree`)!;
      select.value = "/work/example-app-b";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }, rowOf("example-app"));
    await allKind("terminal").click();
    await $(`${MODAL} .picker-open`).click();
    await expect($(MODAL)).not.toExist();
    expect(await waitForCalls(create, 2)).toEqual([
      { path: "/work/example-app-b", environment: null },
      { path: "/work/example-web", environment: null },
    ]);
  });

  describe("a new worktree in the plus modal (A-57, #2463)", () => {
    const NEW = "/work/example-web-feat-x";
    const NEW_APP = "/work/example-app-feat-x";
    const MADE_GROUP = { name: "example-web", color: "blue", projects: [{ environment: null, path: NEW }] };
    const trees = (...extra: ReturnType<typeof orcaWorktree>[]) => orcaOverview(sample(), [orcaWorktree("example-app", "main"), orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" }), ...["example-api", "example-web", "example-lib"].map((repo) => orcaWorktree(repo, "main")), ...extra]);
    const modeOf = (repo: string, mode: "existing" | "new") => $(`${rowOf(repo)} .picker-mode-btn[data-mode="${mode}"]`);
    const fieldOf = (repo: string, name: "branch" | "base") => $(`${rowOf(repo)} .picker-field[data-field="${name}"]`);
    const asNew = async (repo: string, branch: string, base?: string) => {
      await modeOf(repo, "new").click();
      await fieldOf(repo, "branch").setValue(branch);
      if (base !== undefined) await fieldOf(repo, "base").setValue(base);
    };
    // Orca lists the new worktree only once it is made, so the list is swapped between the call and its answer.
    const finishCreate = async (create: string, list = trees(orcaWorktree("example-web", "feat/x", { path: NEW })), path = NEW) => {
      await waitForCalls(create);
      await mock("orca_overview", list);
      await release(create, path);
    };
    const savedProjects = async () => ((await callsOf("orca_selection_set")) as { selection: { openProjects: unknown[] } }[]).at(-1)!.selection.openProjects;
    const waitForStrip = (n: number) => browser.waitUntil(async () => (await strip()).length === n, { timeoutMsg: `the strip never held ${n} group tab(s)` });

    it("draws the choice of an existing or a new worktree, the existing one first, and the two fields of a new one, which the footer and the open button follow", async () => {
      await openOrca(trees(), INSTALLED);
      await pickIn("example-web");
      const row = rowOf("example-web");
      expect(await textsOf(`${row} .picker-mode-btn`)).toEqual(["既存の worktree", "新しい worktree"]);
      expect([await pressed(modeOf("example-web", "existing")), await pressed(modeOf("example-web", "new"))]).toEqual(["true", "false"]);
      expect(await count(`${row} .picker-field`)).toBe(0);
      await expect($(`${MODAL} .picker-group`)).not.toBeDisplayed();
      await modeOf("example-web", "new").click();
      expect([await pressed(modeOf("example-web", "existing")), await pressed(modeOf("example-web", "new"))]).toEqual(["false", "true"]);
      expect(await browser.execute((r) => [...document.querySelectorAll<HTMLInputElement>(`${r} .picker-field`)].map((f) => [f.dataset.field, f.placeholder]), row)).toEqual([
        ["branch", "ブランチ名"],
        ["base", "元のブランチ"],
      ]);
      await expect($(`${MODAL} .picker-group`)).toHaveText("グループ「example-web」");
      await expect($(`${MODAL} .picker-open`)).toBeDisabled();
      await expect($(`${MODAL} .picker-popout`)).toBeDisabled();
      await fieldOf("example-web", "branch").setValue("feat/x");
      await expect($(`${MODAL} .picker-open`)).toBeEnabled();
      await expect($(`${MODAL} .picker-popout`)).toBeEnabled();
      await modeOf("example-web", "existing").click();
      expect(await count(`${row} .picker-field`)).toBe(0);
      await expect($(`${MODAL} .picker-group`)).not.toBeDisplayed();
      await expect($(`${MODAL} .picker-open`)).toBeEnabled();
    });

    it("takes the choice of a worktree out of a row that makes a new one", async () => {
      await openOrca(trees(), INSTALLED);
      await pickIn("example-app");
      expect(await count(`${rowOf("example-app")} select.picker-worktree`)).toBe(1);
      await modeOf("example-app", "new").click();
      expect(await count(`${rowOf("example-app")} select.picker-worktree`)).toBe(0);
      await modeOf("example-app", "existing").click();
      expect(await count(`${rowOf("example-app")} select.picker-worktree`)).toBe(1);
    });

    it("makes the worktree first, then reads the list, then makes a group of the project that holds only the new worktree, selects its tab and starts the kind in it", async () => {
      await openOrca(trees(), INSTALLED);
      await waitForCount("#orca-feed .orca-active", 3);
      const [create, groupCreate, terminal] = await mocks({ orca_worktree_create: holds, project_group_create: [MADE_GROUP], orca_terminal_create: noPane });
      await pickIn("example-web");
      await asNew("example-web", "feat/x", "main");
      await kindOf("example-web", "terminal").click();
      await $(`${MODAL} .picker-open`).click();
      await expect($(MODAL)).not.toExist();
      expect(await waitForCalls(create)).toEqual([{ project: "/work/example-web", branch: "feat/x", base: "main", environment: null }]);
      expect(await callsOf(groupCreate)).toEqual([]);
      await finishCreate(create);
      expect(await waitForCalls(groupCreate)).toEqual([{ name: "example-web", color: null, projects: [{ environment: null, path: NEW }] }]);
      expect(await waitForCalls(terminal)).toEqual([{ path: NEW, environment: null }]);
      await waitForStrip(1);
      expect((await strip()).map((t) => [t.group, t.selected])).toEqual([["example-web", "true"]]);
      expect(await savedProjects()).toEqual([{ environment: null, projectKey: "proj_example-web", worktree: NEW }]);
    });

    it("sends no base when the field is empty, so that Orca's default is used", async () => {
      await openOrca(trees(), INSTALLED);
      await waitForCount("#orca-feed .orca-active", 3);
      const [create] = await mocks({ orca_worktree_create: holds, project_group_create: [MADE_GROUP] });
      await pickIn("example-web");
      await asNew("example-web", "  feat/x  ");
      await $(`${MODAL} .picker-open`).click();
      expect(await waitForCalls(create)).toEqual([{ project: "/work/example-web", branch: "feat/x", base: null, environment: null }]);
      await finishCreate(create);
      await waitForStrip(1);
    });

    it("leaves the group of the project's main worktree as it is, and opens the group of the new worktree beside it", async () => {
      const FEATURE = group("feature-dev", "blue", "example-app");
      const app = { environment: null, projectKey: "proj_example-app" };
      await openOrca(trees(), { project_groups: [FEATURE], orca_agents_installed: [claudeAgent, antigravity], orca_selection_get: { kind: "project", ...app, openProjects: [app] } });
      await waitForCount("#orca-feed .orca-active", 3);
      expect((await strip()).map((t) => [t.group, t.selected])).toEqual([["feature-dev", "true"]]);
      const [create, groupCreate] = await mocks({ orca_worktree_create: holds, project_group_create: [FEATURE, { name: "example-app", color: "purple", projects: [{ environment: null, path: NEW_APP }] }] });
      await pickIn("example-app");
      await asNew("example-app", "feat/x");
      await $(`${MODAL} .picker-open`).click();
      expect(await waitForCalls(create)).toEqual([{ project: "/work/example-app", branch: "feat/x", base: null, environment: null }]);
      await finishCreate(create, trees(orcaWorktree("example-app", "feat/x", { path: NEW_APP })), NEW_APP);
      expect(await waitForCalls(groupCreate)).toEqual([{ name: "example-app", color: null, projects: [{ environment: null, path: NEW_APP }] }]);
      await waitForStrip(2);
      expect((await strip()).map((t) => [t.group, t.selected])).toEqual([
        ["feature-dev", "false"],
        ["example-app", "true"],
      ]);
      expect(await savedProjects()).toEqual([app, { ...app, worktree: NEW_APP }]);
      expect(await callsOf("project_group_add_project")).toEqual([]);
      expect(await callsOf("project_group_remove_project")).toEqual([]);
      expect(await count('#orca-feed .orca-active-group[data-group="feature-dev"] .orca-active')).toBe(1);
    });

    it("puts the new worktree of a row beside the main worktrees of the other rows in the one group of two picked", async () => {
      await openOrca(trees(), INSTALLED);
      await waitForCount("#orca-feed .orca-active", 3);
      const [create, groupCreate] = await mocks({ orca_worktree_create: holds, project_group_create: [{ name: "example-web", color: "blue", projects: [{ environment: null, path: NEW }, { environment: null, path: "/work/example-lib" }] }] });
      await pickIn("example-web", "example-lib");
      await asNew("example-web", "feat/x");
      await expect($(`${MODAL} .picker-group`)).toHaveText("グループ「example-web」");
      await $(`${MODAL} .picker-open`).click();
      await finishCreate(create);
      expect(await waitForCalls(groupCreate)).toEqual([
        {
          name: "example-web",
          color: null,
          projects: [
            { environment: null, path: NEW },
            { environment: null, path: "/work/example-lib" },
          ],
        },
      ]);
      await waitForStrip(1);
      expect((await strip()).map((t) => [t.group, t.selected])).toEqual([["example-web", "true"]]);
      expect(await savedProjects()).toEqual([{ environment: null, projectKey: "proj_example-web", worktree: NEW }, { environment: null, projectKey: "proj_example-lib" }]);
    });

    it("pops the group tab of the new worktree out with 「別ウィンドウで開く」", async () => {
      await openOrca(trees(), INSTALLED);
      await waitForCount("#orca-feed .orca-active", 3);
      const [create, , opened] = await mocks({ orca_worktree_create: holds, project_group_create: [MADE_GROUP], orca_popout_open: "tab-1" });
      await pickIn("example-web");
      await asNew("example-web", "feat/x");
      await $(`${MODAL} .picker-popout`).click();
      await finishCreate(create);
      const [sent] = (await waitForCalls(opened)) as { tab: PopoutTab }[];
      const content = sent.tab.content;
      expect(content.kind === "group" ? [content.groupName, content.projects] : null).toEqual(["example-web", [{ environment: null, projectKey: "proj_example-web" }]]);
      await waitForStrip(0);
    });

    it("shows the failure and opens nothing when the worktree cannot be made", async () => {
      await openOrca(trees(), INSTALLED);
      await waitForCount("#orca-feed .orca-active", 3);
      const [, groupCreate, terminal] = await mocks({ orca_worktree_create: rejects("worktree を作れません: test"), project_group_create: [MADE_GROUP], orca_terminal_create: noPane });
      await pickIn("example-web");
      await asNew("example-web", "feat/x");
      await kindOf("example-web", "terminal").click();
      await $(`${MODAL} .picker-open`).click();
      await expect($(MODAL)).not.toExist();
      await waitForCard("worktree を作れません: test");
      expect(await callsOf(groupCreate)).toEqual([]);
      expect(await callsOf(terminal)).toEqual([]);
      expect(await strip()).toEqual([]);
    });

    it("shows the failure and starts nothing when the group of the new worktree cannot be made", async () => {
      await openOrca(trees(), INSTALLED);
      await waitForCount("#orca-feed .orca-active", 3);
      const [create, , terminal] = await mocks({ orca_worktree_create: holds, project_group_create: rejects("グループを作れません: test"), orca_terminal_create: noPane });
      await pickIn("example-web");
      await asNew("example-web", "feat/x");
      await kindOf("example-web", "terminal").click();
      await $(`${MODAL} .picker-open`).click();
      await finishCreate(create);
      await waitForCard("グループを作れません: test");
      expect(await callsOf(terminal)).toEqual([]);
      expect(await strip()).toEqual([]);
    });
  });

  it("starts what each row asks for one at a time, in the order of the rows and then of the kinds, and follows the last session started", async () => {
    await openOrca(withTwo(), INSTALLED);
    await waitForCount("#orca-feed .orca-active", 3);
    const [, , start, create, agent] = await mocks({
      project_group_create: [group("example-web", "blue", "example-web", "example-api")],
      orca_selection_set: null,
      orca_start: holds,
      orca_terminal_create: holds,
      orca_agent_launch: holds,
    });
    await pickIn("example-web", "example-api");
    await kindOf("example-web", "terminal").click();
    await kindOf("example-web", "claude").click();
    await kindOf("example-api", "agent:antigravity").click();
    await $(`${MODAL} .picker-open`).click();
    await expect($(MODAL)).not.toExist();
    expect(await waitForCalls(start)).toEqual([{ path: "/work/example-web", environment: null }]);
    expect(await callsOf(create)).toEqual([]);
    expect(await callsOf(agent)).toEqual([]);
    await release(start, noPane);
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-web", environment: null }]);
    expect(await callsOf(agent)).toEqual([]);
    await release(create, noPane);
    expect(await waitForCalls(agent)).toEqual([{ path: "/work/example-api", agent: "antigravity", environment: null }]);
    // The last session is waited for (its tab is not in the list yet), as the plus waits for its own start.
    await release(agent, reply);
    await browser.waitUntil(async () => !(await $(".orca-plus").isEnabled()));
  });

  it("starts nothing when no toggle is pressed", async () => {
    await openOrca(withTwo(), INSTALLED);
    await waitForCount("#orca-feed .orca-active", 3);
    const [, , start, create, agent] = await mocks({
      project_group_create: [group("example-web", "blue", "example-web", "example-api")],
      orca_selection_set: null,
      orca_start: noPane,
      orca_terminal_create: noPane,
      orca_agent_launch: noPane,
    });
    await pickIn("example-web", "example-api");
    await $(`${MODAL} .picker-open`).click();
    await expect($(MODAL)).not.toExist();
    await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("example-web");
    expect([await callsOf(start), await callsOf(create), await callsOf(agent)]).toEqual([[], [], []]);
  });

  it("shows the card of a start that failed and goes on with the rest", async () => {
    await openOrca(withTwo(), INSTALLED);
    await waitForCount("#orca-feed .orca-active", 3);
    const [, , start, create] = await mocks({
      project_group_create: [group("example-web", "blue", "example-web", "example-api")],
      orca_selection_set: null,
      orca_start: rejects("Orca は応答しません"),
      orca_terminal_create: noPane,
    });
    await pickIn("example-web", "example-api");
    await kindOf("example-web", "claude").click();
    await kindOf("example-api", "terminal").click();
    await $(`${MODAL} .picker-open`).click();
    await waitForCard("Orca は応答しません");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: null }]);
    expect(await callsOf(start)).toHaveLength(1);
    await expect($(".orca-plus")).toBeEnabled();
  });

  it("asks for the name of the scratchpad file when its turn comes, and the next start waits for the name", async () => {
    await openOrca(withTwo(), INSTALLED);
    await waitForCount("#orca-feed .orca-active", 3);
    const [, , create, made] = await mocks({
      project_group_create: [group("example-web", "blue", "example-web", "example-api")],
      orca_selection_set: null,
      orca_terminal_create: noPane,
      orca_scratchpad_create: MADE,
      orca_file_read: EMPTY,
    });
    await pickIn("example-web", "example-api");
    await kindOf("example-web", "scratchpad").click();
    await kindOf("example-web", "terminal").click();
    await kindOf("example-api", "terminal").click();
    await $(`${MODAL} .picker-open`).click();
    await expect($('.orca-scratch-pop[role="dialog"]')).toBeDisplayed();
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-web", environment: null }]);
    expect(await callsOf(made)).toEqual([]);
    await $(".orca-scratch-actions .text-btn.primary").click();
    expect(await waitForCalls(made)).toEqual([{ path: "/work/example-web", name: "memo.md", environment: null }]);
    expect(await waitForCalls(create, 2)).toEqual([
      { path: "/work/example-web", environment: null },
      { path: "/work/example-api", environment: null },
    ]);
    await expect($('.orca-scratch-pop[role="dialog"]')).not.toExist();
  });

  it("goes on with the next start when the name of the scratchpad file is not given", async () => {
    await openOrca(withTwo(), INSTALLED);
    await waitForCount("#orca-feed .orca-active", 3);
    const [, , create, made] = await mocks({
      project_group_create: [group("example-web", "blue", "example-web", "example-api")],
      orca_selection_set: null,
      orca_terminal_create: noPane,
      orca_scratchpad_create: MADE,
    });
    await pickIn("example-web", "example-api");
    await kindOf("example-web", "scratchpad").click();
    await kindOf("example-api", "terminal").click();
    await $(`${MODAL} .picker-open`).click();
    await expect($('.orca-scratch-pop[role="dialog"]')).toBeDisplayed();
    expect(await callsOf(create)).toEqual([]);
    await $(".orca-scratch-actions .text-btn:not(.primary)").click();
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: null }]);
    expect(await callsOf(made)).toEqual([]);
  });

  it("puts the sessions of the work in a box for each group and the others under グループなし", async () => {
    await openOrca(all(), { project_groups: [group("feature-dev", "blue", "example-app"), group("bugfix", "purple", "example-api")] });
    await waitForCount("#orca-feed .orca-active", 3);
    const parts = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-actives > *")].map((n) =>
        n.classList.contains("orca-active-group")
          ? { group: n.querySelector(".orca-active-group-name")!.textContent, color: n.dataset.groupColor, projects: [...n.querySelectorAll(".orca-active-project")].map((p) => p.textContent) }
          : { other: n.classList.contains("orca-active-solo-head") ? n.textContent : n.querySelector(".orca-active-project")?.textContent },
      ),
    );
    expect(parts).toEqual([
      { group: "bugfix", color: "purple", projects: ["example-api"] },
      { group: "feature-dev", color: "blue", projects: ["example-app"] },
      { other: "グループなし" },
      { other: "example-lib" },
    ]);
    await $('#orca-feed .orca-active-group[data-group="feature-dev"] .orca-active').click();
    await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("feature-dev");
  });

  describe("worktrees of one project in two groups (A-58, #2461)", () => {
    const FEAT = "/work/example-app-feat";
    const FIX = "/work/example-app-fix";
    const FEAT_TAB = "claude:tab_example-app-feat:leaf_1";
    const FIX_TAB = "claude:tab_example-app-fix:leaf_1";
    const worktreeRow = (branch: string, line: string, path: string, name: string) => orcaRow("example-app", branch, line, { path, handle: `term_${name}`, paneKey: `tab_${name}:leaf_1` });
    const app = { environment: null, projectKey: "proj_example-app" };
    const apart = () =>
      orcaOverview(
        [orcaRow("example-app", "main", "Main work"), worktreeRow("feat", "Feature work", FEAT, "example-app-feat")],
        [orcaWorktree("example-app", "main"), orcaWorktree("example-app", "feat", { path: FEAT })],
      );
    const GROUPS_APART = [group("main-dev", "blue", "example-app"), { name: "feat-dev", color: "purple", projects: [{ environment: null, path: FEAT }] }];
    const SELECTION = { kind: "project", environment: null, projectKey: "proj_example-app", openProjects: [app, { ...app, worktree: FEAT }] };
    const strips = async () => (await strip()).map((t) => [t.group, t.selected]);
    const sessionsOf = (box: string) => browser.execute((b) => [...document.querySelectorAll<HTMLElement>(`#orca-feed .orca-active-group[data-group="${b}"] .orca-active`)].map((n) => n.dataset.session), box);
    const shownSessions = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-tabs [data-tab]")].map((n) => n.dataset.tab));

    it("draws a group tab for each worktree's group, and puts each session in the box and the tab of its worktree's group", async () => {
      await openOrca(apart(), { project_groups: GROUPS_APART, orca_selection_get: SELECTION });
      await waitForCount("#orca-feed .orca-active", 2);
      expect(await strips()).toEqual([
        ["main-dev", "true"],
        ["feat-dev", "false"],
      ]);
      expect(await sessionsOf("main-dev")).toEqual([claudeTab("example-app")]);
      expect(await sessionsOf("feat-dev")).toEqual([FEAT_TAB]);
      expect(await shownSessions()).toEqual([claudeTab("example-app")]);
    });

    it("selects the group tab of a worktree and shows only its sessions, and keeps both tabs in the saved selection", async () => {
      await openOrca(apart(), { project_groups: GROUPS_APART, orca_selection_get: SELECTION });
      await waitForCount("#orca-feed .orca-active", 2);
      const saved = await mock("orca_selection_set");
      await $('.orca-ptab[data-group="feat-dev"] .orca-ptab-btn').click();
      await waitForCalls(saved, 1);
      expect(await strips()).toEqual([
        ["main-dev", "false"],
        ["feat-dev", "true"],
      ]);
      expect(await shownSessions()).toEqual([FEAT_TAB]);
      expect(((await callsOf(saved)) as { selection: { openProjects: unknown[] } }[]).at(-1)!.selection.openProjects).toEqual([app, { ...app, worktree: FEAT }]);
    });

    it("selects the group tab of a worktree when its card in the list is pressed, and keeps the other worktree's tab when that card is dropped on another group", async () => {
      await openOrca(apart(), { project_groups: [...GROUPS_APART, group("bugfix", "teal")], orca_selection_get: SELECTION });
      await waitForCount("#orca-feed .orca-active", 2);
      const card = `#orca-feed .orca-active-group[data-group="feat-dev"] .orca-active[data-session="${FEAT_TAB}"]`;
      await $(card).click();
      await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("feat-dev");
      expect(await shownSessions()).toEqual([FEAT_TAB]);
      const added = await mock("project_group_add_project", [
        group("main-dev", "blue", "example-app"),
        { name: "feat-dev", color: "purple", projects: [] },
        { name: "bugfix", color: "teal", projects: [{ environment: null, path: FEAT }] },
      ]);
      await dragCard(card, boxOf("group:bugfix"));
      expect(await waitForCalls(added)).toEqual([{ name: "bugfix", project: { environment: null, path: FEAT } }]);
      await waitForCount('.orca-ptab[data-group="bugfix"]', 1);
      expect(await strips().then((s) => s.map(([name]) => name))).toEqual(["main-dev", "bugfix"]);
      expect(await sessionsOf("main-dev")).toEqual([claudeTab("example-app")]);
      expect(await sessionsOf("bugfix")).toEqual([FEAT_TAB]);
    });

    it("puts a worktree that no group names in the group of its project's main worktree, with no tab of its own", async () => {
      const read = orcaOverview(
        [orcaRow("example-app", "main", "Main work"), worktreeRow("fix", "Fix work", FIX, "example-app-fix")],
        [orcaWorktree("example-app", "main"), orcaWorktree("example-app", "fix", { path: FIX })],
      );
      await openOrca(read, { project_groups: [group("main-dev", "blue", "example-app")], orca_selection_get: { ...SELECTION, openProjects: [app] } });
      await waitForCount("#orca-feed .orca-active", 2);
      expect(await strips()).toEqual([["main-dev", "true"]]);
      expect((await sessionsOf("main-dev")).sort()).toEqual([claudeTab("example-app"), FIX_TAB].sort());
      expect((await shownSessions()).sort()).toEqual([claudeTab("example-app"), FIX_TAB].sort());
    });
  });

  it("folds a box of the work by its head, counts what it holds, and marks the folded box that holds the selected card", async () => {
    await openOrca(all(), { project_groups: [group("feature-dev", "blue", "example-app", "example-api"), group("bugfix", "purple", "example-lib")] });
    await waitForCount("#orca-feed .orca-active", 3);
    const FEATURE = '#orca-feed .orca-active-group[data-group="feature-dev"]';
    const BUGFIX = '#orca-feed .orca-active-group[data-group="bugfix"]';
    await expect($(`${FEATURE} .orca-active-group-head`)).toHaveAttribute("aria-expanded", "true");
    expect(await count(`${FEATURE} .orca-active-group-count`)).toBe(0);
    await $(`${FEATURE} .orca-active-group-head`).click();
    await expect($(`${FEATURE} .orca-active-group-head`)).toHaveAttribute("aria-expanded", "false");
    expect(await count(`${FEATURE} .orca-active`)).toBe(0);
    expect(await textsOf(`${FEATURE} .orca-status-count`)).toEqual(["1", "1"]);
    expect(await count(`${BUGFIX} .orca-active`)).toBe(1);
    expect(await count(`${FEATURE}.has-selected`)).toBe(0);
    await $(`${FEATURE} .orca-active-group-head`).click();
    await expect($(`${FEATURE} .orca-active-group-head`)).toHaveAttribute("aria-expanded", "true");
    expect(await count(`${FEATURE} .orca-active`)).toBe(2);
    await (await $$(`${FEATURE} .orca-active`))[0].click();
    await expect($(`${FEATURE} .orca-active[aria-pressed="true"]`)).toBeDisplayed();
    await $(`${BUGFIX} .orca-active-group-head`).click();
    expect(await textsOf(`${BUGFIX} .orca-status-count`)).toEqual(["1"]);
    expect(await count(`${BUGFIX}.has-selected`)).toBe(0);
    await $(`${FEATURE} .orca-active-group-head`).click();
    expect(await count(`${FEATURE}.has-selected`)).toBe(1);
    await $(`${FEATURE} .orca-active-group-head`).click();
    expect(await count(`${FEATURE}.has-selected`)).toBe(0);
    expect(await count(`${FEATURE} .orca-active[aria-pressed="true"]`)).toBe(1);
  });

  it("draws bordered two-line cards with left agent avatar and status badge inside a group (#2385, #2670)", async () => {
    await openOrca(all(), { project_groups: [group("feature-dev", "blue", "example-app", "example-api")] });
    await waitForCount("#orca-feed .orca-active", 3);
    const FEATURE = '#orca-feed .orca-active-group[data-group="feature-dev"]';
    const cardStyle = await browser.execute((sel) => {
      const card = document.querySelector<HTMLElement>(`${sel} .orca-active`)!;
      const s = getComputedStyle(card);
      return { border: s.borderTopWidth, radius: s.borderRadius, bg: s.backgroundColor };
    }, FEATURE);
    expect(cardStyle).toEqual({ border: "1px", radius: "6px", bg: "rgb(255, 255, 255)" });

    const secondCard = `${FEATURE} .orca-active[data-session="${claudeTab("example-api")}"]`;
    await expect($(`${secondCard} .orca-active-avatar.claude`)).toExist();
    await expect($(`${secondCard} .orca-active-status .orca-ic`)).toHaveAttribute("data-status", "question");
    await expect($(`${secondCard} .orca-active-foot`)).toExist();
    await expect($(`${secondCard} .orca-active-fold`)).not.toExist();
  });

  const workBoxes = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-actives > *")].map((n) => {
        const cards = (n.classList.contains("orca-active") ? [n] : [...n.querySelectorAll<HTMLElement>(".orca-active")]).map((c) => [c.querySelector(".orca-active-title")!.textContent, c.querySelector(".orca-active-badge")?.textContent ?? null]);
        if (n.classList.contains("orca-active-group")) return { group: n.querySelector(".orca-active-group-name")!.textContent, color: n.dataset.groupColor, cards };
        if (n.classList.contains("orca-active-tab")) return { tab: n.querySelector(".orca-active-group-name")!.textContent, project: n.dataset.project, cards };
        return { other: n.classList.contains("orca-active-solo-head") ? n.textContent : cards[0][0] };
      }),
    );
  const withShells = (...shells: string[]) => orcaOverview(sample(), repos.map((repo) => orcaWorktree(repo, "main")), { terminals: shells.map((repo) => orcaTerminal(repo, "zsh")) });

  it("puts the sessions and the shells of each tab of the upper row in a box, in the order of the tabs, a single tab's box apart from a group's", async () => {
    await openOrca(withShells("example-app", "example-lib"), { project_groups: [group("feature-dev", "blue", "example-app")], orca_terminal_read: ["$ zsh"] });
    await waitForCount("#orca-feed .orca-active", 5);
    await open("example-app", "example-lib");
    expect(await workBoxes()).toEqual([
      { group: "feature-dev", color: "blue", cards: [["Write the docs", null], ["zsh", "ターミナル"]] },
      { tab: "example-lib", project: "proj_example-lib", cards: [["Opened the pull request.", null], ["zsh", "ターミナル"]] },
      { other: "グループなし" },
      { other: "Fix the parser" },
    ]);
    await $('#orca-feed .orca-active-tab .orca-active[data-session="orca:term_example-lib_zsh"]').click();
    await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("example-lib");
  });

  it("draws a shell with no agent as a card with the terminal mark, and leaves the sessions of a project with no tab under グループなし", async () => {
    await openOrca(withShells("example-web"), { project_groups: [], orca_terminal_read: ["$ zsh"] });
    await waitForCount("#orca-feed .orca-active", 4);
    expect(await count("#orca-feed .orca-active-tab, #orca-feed .orca-active-group, #orca-feed .orca-active-solo-head")).toBe(0);
    expect(await textsOf("#orca-feed .orca-active-badge")).toEqual(["ターミナル"]);
    expect(await browser.execute(() => [...document.querySelectorAll("#orca-feed .orca-active .orca-active-avatar")].map((a) => a.getAttribute("aria-label")))).toEqual(["Claude", "Claude", "Claude", "ターミナル"]);
    await $('#orca-feed .orca-active[data-session="orca:term_example-web_zsh"]').click();
    await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("example-web");
    await expect($('#orca-feed .orca-active[data-session="orca:term_example-web_zsh"]')).toHaveAttribute("aria-pressed", "true");
    expect(await workBoxes()).toEqual([
      { tab: "example-web", project: "proj_example-web", cards: [["zsh", "ターミナル"]] },
      { other: "グループなし" },
      { other: "Write the docs" },
      { other: "Fix the parser" },
      { other: "Opened the pull request." },
    ]);
  });

  it("draws the work as it was when no session is in a group, with no heading", async () => {
    await openOrca(all(), { project_groups: [group("elsewhere", "red", "example-web")] });
    await waitForCount("#orca-feed .orca-active", 3);
    expect(await count("#orca-feed .orca-active-group")).toBe(0);
    expect(await count("#orca-feed .orca-active-solo-head")).toBe(0);
  });

  it("draws no group for a path that no project has and none of another place", async () => {
    await openOrca(all(), { project_groups: [group("gone", "green", "no-such-repo"), { name: "far", color: "orange", projects: [{ environment: "Studio", path: "/work/example-app" }] }] });
    await waitForCount("#orca-feed .orca-active", 3);
    await open("example-app");
    expect(await count(".orca-ptab[data-group]")).toBe(0);
    expect(await count("#orca-feed .orca-active-group")).toBe(0);
  });

  it("reads the groups again when Rust says they changed, and draws what it reads", async () => {
    await openOrca(all(), { project_groups: [] });
    await open("example-app", "example-web");
    expect(await count(".orca-ptab[data-group]")).toBe(0);
    const read = await mock("project_groups", [group("feature-dev", "green", "example-app", "example-web")]);
    await emitEvent("screen-bridge-changed", "project-groups");
    await waitForCount(".orca-ptab[data-group]", 1);
    expect(await strip()).toEqual([{ group: "feature-dev", project: null, color: "green", title: "feature-dev", counts: [["working", "1"]], selected: "true", hasDot: true }]);
    await waitForCount("#orca-feed .orca-active-group", 1);
    expect((await callsOf(read)).length).toBe(1);
    await mock("project_groups", []);
    await emitEvent("screen-bridge-changed", "project-groups");
    await waitForCount(".orca-ptab[data-group]", 0);
    expect(await ptabNamesOf()).toEqual(["example-app", "example-web"]);
    await waitForCount("#orca-feed .orca-active-group", 0);
  });

  it("supports group add plus, group header menu, card close button and card context menu (#2214, #2240)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app");
    // 1. Left pane header has no `#orca-list-plus` (#2240).
    await expect($("#orca-list-plus")).not.toExist();
    // 2. Group header `+` adds a project to the group.
    const added = await mock("project_group_add_project", [group("feature-dev", "blue", "example-app", "example-api", "example-lib"), GROUPS[1]]);
    await browser.execute(() => document.querySelector<HTMLElement>('#orca-feed .orca-active-group[data-group="feature-dev"] .orca-active-group-add')!.click());
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("lib");
    await $('.project-picker .orca-project[data-key="proj_example-lib"]').click();
    expect(await waitForCalls(added)).toEqual([{ name: "feature-dev", project: { environment: null, path: "/work/example-lib" } }]);
    // 3. Group header right-click opens the group menu.
    await browser.execute(() => {
      document.querySelector('#orca-feed .orca-active-group[data-group="feature-dev"] .orca-active-group-head')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    });
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["別ウィンドウで開く", "グループを編集", "閉じる"]);
    await browser.keys("Escape");
    // 4. Card right-click menu offers detach and close; card × closes the session.
    await browser.execute((session) => {
      document.querySelector(`#orca-feed .orca-active[data-session="${session}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    }, claudeTab("example-api"));
    const menuItems = await textsOf('.menu[role="menu"] button');
    expect(menuItems).toContain("グループから外す");
    expect(menuItems).toContain("セッションを閉じる");
    await browser.keys("Escape");
    const closed = await mock("orca_close", null);
    await browser.execute((session) => {
      document.querySelector<HTMLElement>(`#orca-feed .orca-active[data-session="${session}"] .orca-active-close`)!.click();
    }, claudeTab("example-api"));
    expect(await waitForCalls(closed)).toEqual([{ handle: "term_example-api", environment: null }]);
  });

  it("creates an empty group from the development header +, shows it in the sidebar, edits it, and deletes it via right-click (#2393)", async () => {
    await openOrca(orcaOverview([], [orcaWorktree("example-app", "main")]), { project_groups: [] });
    await expect($("#orca-feed .feed-empty")).toBeDisplayed();
    await expect($("#orca-group-add")).toBeDisplayed();

    const created = [group("backlog", "green")];
    const create = await mock("project_group_create", created);
    await $("#orca-group-add").click();
    await pickItem("グループを追加");
    await expect($(".project-group-pop")).toBeDisplayed();
    await expect($(".project-group-pop")).toHaveAttribute("aria-label", "グループを追加");
    await expect($(".project-group-actions .primary")).toHaveText("追加");
    await expect($(".project-group-input")).toHaveValue("");
    await $('.project-group-swatch[data-group-color="green"]').click();
    await $(".project-group-input").setValue("backlog");
    await $(".project-group-actions .primary").click();
    await expect($(".project-group-pop")).not.toExist();
    expect(await callsOf(create)).toEqual([{ name: "backlog", color: "green", projects: [] }]);

    await waitForCount('#orca-feed .orca-active-group[data-group="backlog"]', 1);
    expect(await count("#orca-feed .feed-empty")).toBe(0);

    // Edit the empty group via sidebar edit button.
    const editBtn = '#orca-feed .orca-active-group[data-group="backlog"] .orca-active-group-edit';
    expect(await styleOf(editBtn, "visibility")).toBe("hidden");
    const updated = [group("ideas", "teal")];
    const update = await mock("project_group_update", updated);
    await browser.execute((sel) => document.querySelector<HTMLElement>(sel)!.click(), editBtn);
    await expect($(".project-group-pop")).toBeDisplayed();
    await expect($(".project-group-pop")).toHaveAttribute("aria-label", "グループを編集");
    await expect($(".project-group-input")).toHaveValue("backlog");
    await $('.project-group-swatch[data-group-color="teal"]').click();
    await $(".project-group-input").setValue("ideas");
    await browser.keys("Enter");
    await expect($(".project-group-pop")).not.toExist();
    expect(await callsOf(update)).toEqual([{ name: "backlog", newName: "ideas", color: "teal" }]);
    await waitForCount('#orca-feed .orca-active-group[data-group="ideas"][data-group-color="teal"]', 1);

    // Right-click menu on empty group offers edit and delete; deleting removes the box.
    const del = await mock("project_group_delete", []);
    await browser.execute(() => {
      document.querySelector('#orca-feed .orca-active-group[data-group="ideas"] .orca-active-group-head')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    });
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["グループを編集", "グループを削除"]);
    await pickItem("グループを削除");
    expect(await waitForCalls(del)).toEqual([{ name: "ideas" }]);
    await waitForCount("#orca-feed .orca-active-group", 0);
    await expect($("#orca-feed .feed-empty")).toBeDisplayed();
  });

  it("edits both an open group tab and a popped-out group from the sidebar edit button (#2393)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-lib");

    // 1. Edit a group with an open tab in the main window via sidebar edit button.
    const updateMain = await mock("project_group_update", [group("feature-renamed", "orange", "example-app", "example-api"), GROUPS[1]]);
    await browser.execute(() => document.querySelector<HTMLElement>('#orca-feed .orca-active-group[data-group="feature-dev"] .orca-active-group-edit')!.click());
    await expect($(".project-group-pop")).toBeDisplayed();
    await $('.project-group-swatch[data-group-color="orange"]').click();
    await $(".project-group-input").setValue("feature-renamed");
    await $(".project-group-actions .primary").click();
    await expect($(".project-group-pop")).not.toExist();
    expect(await callsOf(updateMain)).toEqual([{ name: "feature-dev", newName: "feature-renamed", color: "orange" }]);
    await waitForCount('#orca-feed .orca-active-group[data-group="feature-renamed"][data-group-color="orange"]', 1);

    // 2. Pop out bugfix, then edit it via sidebar edit button and confirm popout update.
    const opened = await mock("orca_popout_open", "tab-1");
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="bugfix"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
    await pickItem("別ウィンドウで開く");
    await waitForCalls(opened);
    await browser.waitUntil(async () => !(await ptabNamesOf()).includes("bugfix"));

    // Right-click menu on popped-out group offers edit only (not empty-group delete).
    await browser.execute(() => {
      document.querySelector('#orca-feed .orca-active-group[data-group="bugfix"] .orca-active-group-head')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    });
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["グループを編集"]);
    await browser.keys("Escape");

    const updatePop = await mock("project_group_update", [group("feature-renamed", "orange", "example-app", "example-api"), group("hotfix", "red", "example-lib")]);
    const moved = await mock("orca_popout_update", null);
    await browser.execute(() => document.querySelector<HTMLElement>('#orca-feed .orca-active-group[data-group="bugfix"] .orca-active-group-edit')!.click());
    await expect($(".project-group-pop")).toBeDisplayed();
    await $('.project-group-swatch[data-group-color="red"]').click();
    await $(".project-group-input").setValue("hotfix");
    await browser.keys("Enter");
    await expect($(".project-group-pop")).not.toExist();
    expect(await callsOf(updatePop)).toEqual([{ name: "bugfix", newName: "hotfix", color: "red" }]);
    const [sent] = (await waitForCalls(moved)) as { was: string; tab: PopoutTab }[];
    expect(sent.was).toBe("group:bugfix");
    expect(sent.tab).toMatchObject({ tab: "group:hotfix", title: "hotfix", content: { kind: "group", groupName: "hotfix", color: "red" } });
  });

  it("writes a failed read to the log and draws no group", async () => {
    await openOrca(all(), { project_groups: rejects("project-groups.json を読めません") });
    await open("example-app");
    expect(await count(".orca-ptab[data-group]")).toBe(0);
    expect(await logged()).toContainEqual({ level: "error", source: "orca", message: "project-groups.json を読めません" });
  });

  it("mixes session tabs of all projects in a persisted group with project badges and uses a group layout key (A-58, #1950)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app");
    await waitForCount(".orca-tabs .orca-tab", 2);
    const tabs = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>(".orca-tabs .orca-tab")].map((el) => ({
        id: el.dataset.tab,
        proj: el.querySelector(".orca-tab-proj")?.textContent ?? null,
        title: el.querySelector(".orca-tab-btn")?.getAttribute("title") ?? null,
        inTab: el.querySelector(".orca-tab-title") !== null,
      })),
    );
    expect(tabs).toEqual([
      { id: claudeTab("example-app"), proj: "example-app", title: "Write the docs", inTab: false },
      { id: claudeTab("example-api"), proj: "example-api", title: "Fix the parser", inTab: false },
    ]);
    const calls = (await callsOf("orca_panes")) as { environment: string | null; project: string; tabs: string[] }[];
    expect(calls.some((c) => c.environment === null && c.project === "group:feature-dev" && c.tabs.length === 2)).toBe(true);
    await $(`.orca-tabs [data-tab="${claudeTab("example-api")}"] .orca-tab-btn`).click();
    await expect($(`.orca-tabs [data-tab="${claudeTab("example-api")}"] [role="tab"]`)).toHaveAttribute("aria-selected", "true");
    await expect($(`#orca-feed .orca-active[data-session="${claudeTab("example-api")}"]`)).toHaveAttribute("aria-pressed", "true");
  });

  it("switches target project from the plus menu header, updates AI CLIs, and adds the launched project to the current group (#1950)", async () => {
    await openOrca(all(), { project_groups: GROUPS, orca_agents_installed: [claudeAgent, antigravity] });
    await open("example-app");
    const addProject = await mock("project_group_add_project", [group("feature-dev", "blue", "example-app", "example-api", "example-lib"), group("bugfix", "purple")]);
    const create = await mock("orca_terminal_create", noPane);
    await pressPlus();
    await expect($(".orca-start-project")).toHaveText("example-app");
    await $(".orca-start-project").click();
    await expect($(".project-picker")).toBeDisplayed();
    expect(await count(".project-picker .picker-right, .project-picker .picker-open, .project-picker .picker-check")).toBe(0);
    await $(".project-picker input").setValue("lib");
    await $('.project-picker .orca-project[data-key="proj_example-lib"]').click();
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    await expect($(".orca-start-project")).toHaveText("example-lib");
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE, ANTIGRAVITY]);
    await pickItem(TERMINAL);
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-lib", environment: null }]);
    expect(await waitForCalls(addProject)).toEqual([{ name: "feature-dev", project: { environment: null, path: "/work/example-lib" } }]);
  });

  it("shows recent projects when the plus menu project switcher opens empty and records the picked project (#2432)", async () => {
    const recorded = await mock("orca_project_recent_record", []);
    await openOrca(all(), {
      project_groups: GROUPS,
      orca_selection_get: { kind: "project", environment: null, projectKey: "proj_example-app", openProjects: [{ environment: null, projectKey: "proj_example-app" }] },
      orca_project_recent_get: [
        { environment: null, projectKey: "proj_example-lib" },
        { environment: null, projectKey: "proj_example-web" },
      ],
    });
    await waitForCount(".orca-tabs .orca-tab", 2);
    await pressPlus();
    await $(".orca-start-project").click();
    await expect($(".project-picker")).toBeDisplayed();
    await expect($(".project-picker .picker-sec-head")).toHaveText("最近よく使うプロジェクト");
    expect(await textsOf(".project-picker .orca-project-name")).toEqual(["example-lib", "example-web"]);
    await $('.project-picker .orca-project[data-key="proj_example-lib"]').click();
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    await expect($(".orca-start-project")).toHaveText("example-lib");
    expect(await waitForCalls(recorded)).toEqual([{ environment: null, projectKey: "proj_example-lib" }]);
  });

  it("creates a persistent group when launching another project from an ungrouped solo tab (#1950)", async () => {
    await openOrca(all(), { project_groups: [] });
    await open("example-web");
    const createGroup = await mock("project_group_create", [group("example-web", "blue", "example-web", "example-api")]);
    const create = await mock("orca_terminal_create", noPane);
    await pressPlus();
    await expect($(".orca-start-project")).toHaveText("example-web");
    await $(".orca-start-project").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("api");
    await $('.project-picker .orca-project[data-key="proj_example-api"]').click();
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    await expect($(".orca-start-project")).toHaveText("example-api");
    await pickItem(TERMINAL);
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: null }]);
    expect(await waitForCalls(createGroup)).toEqual([
      {
        name: "example-web",
        color: null,
        projects: [
          { environment: null, path: "/work/example-web" },
          { environment: null, path: "/work/example-api" },
        ],
      },
    ]);
  });

  it("reorders upper-row group tabs by horizontal drag and persists the order in orca_selection_set (#1951)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-web", "example-lib");
    expect(await ptabNamesOf()).toEqual(["feature-dev", "example-web", "bugfix"]);
    const dragPtab = (fromSel: string, toSel: string, edge: "left" | "right", hold = false) =>
      browser.execute(
        (fSel, tSel, side, stay, once) => {
          if (!window.__e2e_once__(once)) return;
          const fire = (target: EventTarget, type: string, x: number, y: number) =>
            target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 11, isPrimary: true }));
          const fromBtn = document.querySelector<HTMLElement>(fSel)!;
          const fRect = fromBtn.getBoundingClientRect();
          const tRect = document.querySelector<HTMLElement>(tSel)!.getBoundingClientRect();
          const tx = side === "left" ? tRect.left + 2 : tRect.right - 2;
          const ty = tRect.top + tRect.height / 2;
          fire(fromBtn, "pointerdown", fRect.left + fRect.width / 2, fRect.top + fRect.height / 2);
          fire(document, "pointermove", tx, ty);
          if (!stay) fire(document, "pointerup", tx, ty);
        },
        fromSel,
        toSel,
        edge,
        hold,
        onceId(),
      );
    await dragPtab('.orca-ptab[data-group="bugfix"] .orca-ptab-btn', '.orca-ptab[data-group="feature-dev"]', "left", true);
    await expect($(".orca-drop.orca-drop-line")).toBeDisplayed();
    await browser.execute(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await waitForCount(".orca-drop", 0);
    expect(await ptabNamesOf()).toEqual(["feature-dev", "example-web", "bugfix"]);
    const selBefore = (await callsOf("orca_selection_set")).length;
    await dragPtab('.orca-ptab[data-group="bugfix"] .orca-ptab-btn', '.orca-ptab[data-group="feature-dev"]', "left");
    expect(await ptabNamesOf()).toEqual(["bugfix", "feature-dev", "example-web"]);
    await browser.waitUntil(async () => (await callsOf("orca_selection_set")).length > selBefore);
    const saved = (await callsOf("orca_selection_set")).at(-1) as { selection: { openProjects: { projectKey: string }[] } };
    expect(saved.selection.openProjects.map((p) => p.projectKey)).toEqual(["proj_example-lib", "proj_example-app", "proj_example-web"]);
  });

  describe("drag of an upper-row group tab out of the app (A-46, A-57, #2160)", () => {
    const dragBugfix = (clientAt: "outside" | "inside", hold = false) =>
      browser.execute(
        (where, stay, once) => {
          if (!window.__e2e_once__(once)) return;
          const fire = (target: EventTarget, type: string, x: number, y: number, sx: number, sy: number) =>
            target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, screenX: sx, screenY: sy, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 13, isPrimary: true }));
          const fromBtn = document.querySelector<HTMLElement>('.orca-ptab[data-group="bugfix"] .orca-ptab-btn')!;
          const rect = fromBtn.getBoundingClientRect();
          fire(fromBtn, "pointerdown", rect.left + rect.width / 2, rect.top + rect.height / 2, 0, 0);
          const x = where === "outside" ? window.innerWidth + 40 : rect.left + rect.width / 2 + 20;
          const y = rect.top + rect.height / 2;
          const sx = window.screenX + x;
          const sy = window.screenY + y;
          fire(document, "pointermove", x, y, sx, sy);
          if (!stay) fire(document, "pointerup", x, y, 1234, 321);
        },
        clientAt,
        hold,
        onceId(),
      );

    it("opens the group in a window of its own at the point where the pointer was let go, and takes its tab out of the strip", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-web", "example-lib");
      const opened = await mock("orca_popout_open", "tab-1");
      await dragBugfix("outside");
      const [sent] = (await waitForCalls(opened)) as { tab: PopoutTab; position?: { x: number; y: number } }[];
      expect(sent.position).toEqual({ x: 1234, y: 321 });
      expect(sent.tab).toMatchObject({ tab: "group:bugfix", content: { kind: "group", groupName: "bugfix", color: "purple" } });
      await browser.waitUntil(async () => !(await ptabNamesOf()).includes("bugfix"));
      expect(await ptabNamesOf()).toEqual(["feature-dev", "example-web"]);
    });

    it("shows the mark of a window of its own on the shadow of the tab only while the pointer is out of the window, and opens nothing at an Escape", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-web", "example-lib");
      const opened = await mock("orca_popout_open", "tab-1");
      await dragBugfix("inside", true);
      await expect($(".orca-tab-ghost")).toBeDisplayed();
      await expect($(".orca-tab-ghost")).toHaveAttribute("data-out", "false");
      await expect($(".orca-tab-ghost svg")).not.toExist();
      await dragBugfix("outside", true);
      await expect($(".orca-tab-ghost")).toHaveAttribute("data-out", "true");
      await expect($(".orca-tab-ghost svg")).toBeDisplayed();
      await browser.execute(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      await waitForCount(".orca-tab-ghost", 0);
      expect(await callsOf(opened)).toEqual([]);
      expect(await ptabNamesOf()).toEqual(["feature-dev", "example-web", "bugfix"]);
    });

    it("opens no window for a tab let go of inside the window", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-web", "example-lib");
      const opened = await mock("orca_popout_open", "tab-1");
      await dragBugfix("inside");
      await waitForCount(".orca-tab-ghost", 0);
      expect(await callsOf(opened)).toEqual([]);
      expect(await ptabNamesOf()).toEqual(["feature-dev", "example-web", "bugfix"]);
    });
  });

  it("reorders lower-row tabs within the same pane by drag (#1951)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app");
    await waitForCount(".orca-tabs .orca-tab", 2);
    const appTab = claudeTab("example-app");
    const apiTab = claudeTab("example-api");
    await browser.execute(
      (fromId, toId, once) => {
        if (!window.__e2e_once__(once)) return;
        const fire = (target: EventTarget, type: string, x: number, y: number) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 12, isPrimary: true }));
        const fromBtn = document.querySelector<HTMLElement>(`.orca-tabs [data-tab="${fromId}"] .orca-tab-btn`)!;
        const fRect = fromBtn.getBoundingClientRect();
        const tRect = document.querySelector<HTMLElement>(`.orca-tabs [data-tab="${toId}"]`)!.getBoundingClientRect();
        fire(fromBtn, "pointerdown", fRect.left + fRect.width / 2, fRect.top + fRect.height / 2);
        fire(document, "pointermove", tRect.left + 2, tRect.top + tRect.height / 2);
        fire(document, "pointerup", tRect.left + 2, tRect.top + tRect.height / 2);
      },
      apiTab,
      appTab,
      onceId(),
    );
    await browser.waitUntil(async () => {
      const ids = await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-tabs .orca-tab")].map((el) => el.dataset.tab));
      return ids[0] === apiTab && ids[1] === appTab;
    });
    const calls = (await callsOf("orca_panes")) as { op: { kind: string; pane?: string; tab?: string; before?: string | null } | null }[];
    expect(calls.some((c) => c.op?.kind === "reorder" && c.op.pane === "p1" && c.op.tab === apiTab && c.op.before === appTab)).toBe(true);
  });

  it("moves a lower-row tab's project into another persisted group or creates a group when dropped on a solo tab (#1951)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-lib", "example-web");
    await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn').click();
    await waitForCount(".orca-tabs .orca-tab", 2);
    const apiTab = claudeTab("example-api");
    const addProject = await mock("project_group_add_project", [group("feature-dev", "blue", "example-app"), group("bugfix", "purple", "example-lib", "example-api")]);
    const dragTabTo = (tabId: string, targetSel: string) =>
      browser.execute(
        (id, sel, once) => {
          if (!window.__e2e_once__(once)) return;
          const fire = (target: EventTarget, type: string, x: number, y: number) =>
            target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 13, isPrimary: true }));
          const fromBtn = document.querySelector<HTMLElement>(`.orca-tabs [data-tab="${id}"] .orca-tab-btn`)!;
          const fRect = fromBtn.getBoundingClientRect();
          const tRect = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
          const tx = tRect.left + tRect.width / 2;
          const ty = tRect.top + tRect.height / 2;
          fire(fromBtn, "pointerdown", fRect.left + fRect.width / 2, fRect.top + fRect.height / 2);
          fire(document, "pointermove", tx, ty);
          fire(document, "pointerup", tx, ty);
        },
        tabId,
        targetSel,
        onceId(),
      );
    await dragTabTo(apiTab, '.orca-ptab[data-group="bugfix"]');
    expect(await waitForCalls(addProject)).toEqual([{ name: "bugfix", project: { environment: null, path: "/work/example-api" } }]);
    await expect($('.orca-ptab[data-group="bugfix"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");
    const createGroup = await mock("project_group_create", [group("feature-dev", "blue", "example-app"), group("bugfix", "purple", "example-lib"), group("example-web", "green", "example-web", "example-api")]);
    await dragTabTo(apiTab, '.orca-ptab[data-project="proj_example-web"]');
    expect(await waitForCalls(createGroup)).toEqual([
      {
        name: "example-web",
        color: null,
        projects: [
          { environment: null, path: "/work/example-web" },
          { environment: null, path: "/work/example-api" },
        ],
      },
    ]);
    await expect($('.orca-ptab[data-group="example-web"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");
  });

  const cardPointer = (kind: "pointerdown" | "pointermove" | "pointerup", card: string, at: string, dx = 0, click = false) =>
    browser.execute(
      (k, cardSel, atSel, offset, once, andClick) => {
        if (!window.__e2e_once__(once)) return;
        const from = document.querySelector<HTMLElement>(cardSel)!;
        const r = document.querySelector<HTMLElement>(atSel)!.getBoundingClientRect();
        const init = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2 + offset, clientY: r.top + r.height / 2, button: 0, buttons: k === "pointerup" ? 0 : 1, pointerId: 15, isPrimary: true };
        (k === "pointerdown" ? from : document).dispatchEvent(new PointerEvent(k, init));
        // In the same task as the release, as the click of a real release is: the swallow of the drag is gone a task later.
        if (andClick) from.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      },
      kind,
      card,
      at,
      dx,
      onceId(),
      click,
    );
  const dragCard = async (card: string, to: string, release = true, click = false) => {
    await cardPointer("pointerdown", card, card);
    await cardPointer("pointermove", card, to);
    if (release) await cardPointer("pointerup", card, to, 0, click);
  };
  const cardOf = (repo: string) => `#orca-feed .orca-active[data-session="${claudeTab(repo)}"]`;
  const boxOf = (id: string) => `#orca-feed [data-group-box="${id}"]`;
  const FEATURE_APP = [group("feature-dev", "blue", "example-app"), group("bugfix", "purple", "example-api")];

  it("moves the project of a card into the group of another box when the card is dropped on it, and selects the card (A-58, #2443)", async () => {
    await openOrca(all(), { project_groups: FEATURE_APP });
    await open("example-app", "example-api");
    await waitForCount("#orca-feed .orca-active", 3);
    const added = await mock("project_group_add_project", [group("feature-dev", "blue"), group("bugfix", "purple", "example-api", "example-app")]);
    await dragCard(cardOf("example-app"), boxOf("group:bugfix"), false);
    await expect($(".orca-tab-ghost")).toHaveText("example-app");
    expect(await count(".orca-drop")).toBe(1);
    await cardPointer("pointerup", cardOf("example-app"), boxOf("group:bugfix"));
    expect(await waitForCalls(added)).toEqual([{ name: "bugfix", project: { environment: null, path: "/work/example-app" } }]);
    await waitForCount(`${boxOf("group:bugfix")} .orca-active[data-session="${claudeTab("example-app")}"]`, 1);
    await expect($(cardOf("example-app"))).toHaveAttribute("aria-pressed", "true");
    expect(await count(".orca-tab-ghost, .orca-drop")).toBe(0);
  });

  it("moves the project of a card into an empty group's box, and the click after the drop does not select the card (A-58, #2443)", async () => {
    await openOrca(all(), { project_groups: [group("feature-dev", "blue", "example-app"), group("backlog", "teal")] });
    await waitForCount(boxOf("group:backlog"), 1);
    const added = await mock("project_group_add_project", [group("feature-dev", "blue"), group("backlog", "teal", "example-app")]);
    await expect($(cardOf("example-app"))).toHaveAttribute("aria-pressed", "false");
    await dragCard(cardOf("example-app"), boxOf("group:backlog"), true, true);
    expect(await waitForCalls(added)).toEqual([{ name: "backlog", project: { environment: null, path: "/work/example-app" } }]);
    await waitForCount(`${boxOf("group:backlog")} .orca-active`, 1);
    await expect($(cardOf("example-app"))).toHaveAttribute("aria-pressed", "false");
  });

  it("makes a group of the two projects when a card is dropped on the box of a single tab (A-58, #2443)", async () => {
    await openOrca(all(), { project_groups: [group("feature-dev", "blue", "example-app")] });
    await open("example-lib");
    await waitForCount("#orca-feed .orca-active-tab", 1);
    const created = await mock("project_group_create", [group("feature-dev", "blue"), group("example-lib", "green", "example-lib", "example-app")]);
    await dragCard(cardOf("example-app"), "#orca-feed .orca-active-tab");
    expect(await waitForCalls(created)).toEqual([
      {
        name: "example-lib",
        color: null,
        projects: [
          { environment: null, path: "/work/example-lib" },
          { environment: null, path: "/work/example-app" },
        ],
      },
    ]);
  });

  it("draws no target on the card's own box and calls nothing when the card is dropped there (A-58, #2443)", async () => {
    await openOrca(all(), { project_groups: FEATURE_APP });
    await open("example-app", "example-api");
    await waitForCount("#orca-feed .orca-active", 3);
    const [added, created] = await mocks({ project_group_add_project: FEATURE_APP, project_group_create: FEATURE_APP });
    await dragCard(cardOf("example-app"), boxOf("group:feature-dev"), false);
    await expect($(".orca-tab-ghost")).toBeDisplayed();
    expect(await count(".orca-drop")).toBe(0);
    await cardPointer("pointerup", cardOf("example-app"), boxOf("group:feature-dev"));
    await waitForCount(".orca-tab-ghost", 0);
    expect([await callsOf(added), await callsOf(created)]).toEqual([[], []]);
  });

  it("cancels the drag of a card with Escape and calls nothing at the release (A-58, #2443)", async () => {
    await openOrca(all(), { project_groups: FEATURE_APP });
    await open("example-app", "example-api");
    await waitForCount("#orca-feed .orca-active", 3);
    const [added, created] = await mocks({ project_group_add_project: FEATURE_APP, project_group_create: FEATURE_APP });
    await dragCard(cardOf("example-app"), boxOf("group:bugfix"), false);
    expect(await count(".orca-tab-ghost, .orca-drop")).toBe(2);
    await browser.execute(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await waitForCount(".orca-tab-ghost, .orca-drop", 0);
    await cardPointer("pointerup", cardOf("example-app"), boxOf("group:bugfix"));
    expect([await callsOf(added), await callsOf(created)]).toEqual([[], []]);
  });

  it("starts no drag under 5 px: the card is selected and nothing is called (A-58, #2443)", async () => {
    await openOrca(all(), { project_groups: FEATURE_APP });
    await open("example-app", "example-api");
    await waitForCount("#orca-feed .orca-active", 3);
    const [added, created] = await mocks({ project_group_add_project: FEATURE_APP, project_group_create: FEATURE_APP });
    await expect($(cardOf("example-app"))).toHaveAttribute("aria-pressed", "false");
    await cardPointer("pointerdown", cardOf("example-app"), cardOf("example-app"));
    await cardPointer("pointermove", cardOf("example-app"), cardOf("example-app"), 3);
    expect(await count(".orca-tab-ghost, .orca-drop")).toBe(0);
    await cardPointer("pointerup", cardOf("example-app"), cardOf("example-app"), 3, true);
    await expect($(cardOf("example-app"))).toHaveAttribute("aria-pressed", "true");
    expect([await callsOf(added), await callsOf(created)]).toEqual([[], []]);
  });

  it("detaches a lower-row tab's project into a solo group tab at the end when dropped on empty space of the upper bar (#1951)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-lib");
    await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn').click();
    await waitForCount(".orca-tabs .orca-tab", 2);
    const apiTab = claudeTab("example-api");
    const removeProject = await mock("project_group_remove_project", [group("feature-dev", "blue", "example-app"), group("bugfix", "purple", "example-lib")]);
    await browser.execute(
      (id, once) => {
        if (!window.__e2e_once__(once)) return;
        const fire = (target: EventTarget, type: string, x: number, y: number) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 14, isPrimary: true }));
        const fromBtn = document.querySelector<HTMLElement>(`.orca-tabs [data-tab="${id}"] .orca-tab-btn`)!;
        const fRect = fromBtn.getBoundingClientRect();
        const barRect = document.querySelector<HTMLElement>("#orca-ptabbar")!.getBoundingClientRect();
        const tx = barRect.right - 10;
        const ty = barRect.top + barRect.height / 2;
        fire(fromBtn, "pointerdown", fRect.left + fRect.width / 2, fRect.top + fRect.height / 2);
        fire(document, "pointermove", tx, ty);
        fire(document, "pointerup", tx, ty);
      },
      apiTab,
      onceId(),
    );
    expect(await waitForCalls(removeProject)).toEqual([{ name: "feature-dev", project: { environment: null, path: "/work/example-api" } }]);
    await browser.waitUntil(async () => (await ptabNamesOf()).join(",") === "feature-dev,bugfix,example-api");
    await expect($('.orca-ptab[data-project="proj_example-api"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");
  });

  // The group is changed in Rust before the event (A-59, #2441): the screen only opens the tab, so no group command is called from it.
  it("opens a teammate-started project as a tab without changing the selection and calls no group command (#2441)", async () => {
    await openOrca(all(), { project_groups: [group("feature-dev", "blue", "example-app", "example-api")] });
    await open("example-app", "example-web");
    await expect($('.orca-ptab[data-project="proj_example-web"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");
    const [addProject, createGroup] = await mocks({ project_group_add_project: GROUPS, project_group_create: GROUPS });
    const selBefore = (await callsOf("orca_selection_set")).length;
    await emitEvent("teammate-started", { callerTerminal: "term_example-app", project: "/work/example-lib", environment: null });
    await browser.waitUntil(async () => (await callsOf("orca_selection_set")).length > selBefore);
    const saved = (await callsOf("orca_selection_set")).at(-1) as { selection: { projectKey: string | null; openProjects: { projectKey: string }[] } };
    expect(saved.selection.projectKey).toBe("proj_example-web");
    expect(saved.selection.openProjects.map((p) => p.projectKey)).toContain("proj_example-lib");
    expect([await callsOf(addProject), await callsOf(createGroup)]).toEqual([[], []]);
    await expect($('.orca-ptab[data-project="proj_example-web"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");
  });

  it("opens a teammate-started project that is already in another group as a tab and leaves the groups to Rust (#2441)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app");
    const [addProject, createGroup] = await mocks({ project_group_add_project: GROUPS, project_group_create: GROUPS });
    const selBefore = (await callsOf("orca_selection_set")).length;
    await emitEvent("teammate-started", { callerTerminal: "term_example-app", project: "/work/example-lib", environment: null });
    await browser.waitUntil(async () => (await callsOf("orca_selection_set")).length > selBefore);
    const saved = (await callsOf("orca_selection_set")).at(-1) as { selection: { openProjects: { projectKey: string }[] } };
    expect(saved.selection.openProjects.map((p) => p.projectKey)).toContain("proj_example-lib");
    expect([await callsOf(addProject), await callsOf(createGroup)]).toEqual([[], []]);
  });

  it("calls no group command for teammate-started with an unknown or empty caller handle (#2441)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app");
    const addProject = await mock("project_group_add_project", GROUPS);
    const createGroup = await mock("project_group_create", GROUPS);
    await emitEvent("teammate-started", { callerTerminal: "term_unknown", project: "/work/example-lib", environment: null });
    await emitEvent("teammate-started", { callerTerminal: "", project: "/work/example-lib", environment: null });
    await browser.pause(300);
    expect(await callsOf(addProject)).toEqual([]);
    expect(await callsOf(createGroup)).toEqual([]);
    await expect($('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");
  });

  it("splits a group tab to the right via context menu and collapses back when closed (#2242)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-lib");
    expect(await count(".orca-gdivider")).toBe(0);
    expect(await count(".orca-gpane")).toBe(1);
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="bugfix"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
    await browser.waitUntil(async () => (await count('.menu[role="menu"] button')) > 0);
    const labels = await browser.execute(() => [...document.querySelectorAll<HTMLElement>('.menu[role="menu"] button')].map((b) => b.getAttribute("aria-label") ?? b.textContent));
    expect(labels).toEqual(["右に分割", "別ウィンドウで開く", "グループを編集", "閉じる"]);
    await pickItem("右に分割");
    await waitForCount(".orca-gpane", 2);
    expect(await count(".orca-gdivider")).toBe(1);
    await expect($('.orca-gpane[data-gpane="p2"] .orca-ptab[data-group="bugfix"]')).toExist();
    // Closing the last tab in the right pane collapses back to one pane.
    await $('.orca-gpane[data-gpane="p2"] .orca-ptab[data-group="bugfix"] .orca-ptab-close').click();
    await waitForCount(".orca-gpane", 1);
    expect(await count(".orca-gdivider")).toBe(0);
  });

  it("pops out a group tab via context menu, marks it away, focuses on left-list click, returns it on restore, and ends a single project's tab on close (#1974, #2168, #2261)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-lib", "example-web");
    const popoutOpened = await mock("orca_popout_open", "tab-1");
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-project="proj_example-web"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
    await pickItem("別ウィンドウで開く");
    const openedCalls = (await waitForCalls(popoutOpened, 1)) as { tab: { tab: string; content: { kind: string; groupId: string; groupName: string | null } } }[];
    expect(openedCalls[0].tab.content.kind).toBe("group");
    expect(openedCalls[0].tab.content.groupName).toBeNull();
    await browser.waitUntil(async () => !(await ptabNamesOf()).includes("example-web"));

    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
    await pickItem("別ウィンドウで開く");
    const openedCalls2 = (await waitForCalls(popoutOpened, 2)) as { tab: { tab: string; content: { kind: string; groupId: string; groupName: string | null; projects: { environment: string | null; projectKey: string }[] } } }[];
    expect(openedCalls2[1].tab.tab).toBe("group:feature-dev");
    expect(openedCalls2[1].tab.content).toEqual({
      kind: "group",
      groupId: "group:feature-dev",
      groupName: "feature-dev",
      color: "blue",
      projects: [
        { environment: null, projectKey: "proj_example-app" },
        { environment: null, projectKey: "proj_example-api" },
      ],
      streamed: [],
    });
    await browser.waitUntil(async () => !(await ptabNamesOf()).includes("feature-dev"));

    const focused = await mock("orca_popout_focus", null);
    await $(`#orca-feed .orca-active[data-session="${claudeTab("example-app")}"]`).click();
    expect(await waitForCalls(focused)).toEqual([{ tab: "group:feature-dev" }]);

    const ended = await mock("orca_popout_end", null);
    await sendPopout({ kind: "restore", tab: "group:feature-dev" });
    expect(await waitForCalls(ended, 1)).toEqual([{ tab: "group:feature-dev" }]);
    await browser.waitUntil(async () => (await ptabNamesOf()).includes("feature-dev"));
    await expect($('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");

    const soloId = openedCalls[0].tab.tab;
    const del = await mock("project_group_delete", GROUPS);
    await sendPopout({ kind: "close", tab: soloId });
    expect(await waitForCalls(ended, 2)).toEqual([{ tab: "group:feature-dev" }, { tab: soloId }]);
    expect(await callsOf(del)).toEqual([]);
    // A restored group tab returns at the end of the strip (returnGroupTab), and the close is handled after orca_popout_end answers.
    await browser.waitUntil(async () => JSON.stringify(await ptabNamesOf()) === JSON.stringify(["bugfix", "feature-dev"]));
  });

  describe("the red button of a group's window of its own ends the group (A-46, #2261)", () => {
    const popOutFeatureDev = async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-api", "example-web", "example-lib");
      await mock("orca_popout_open", "tab-1");
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      await browser.waitUntil(async () => !(await ptabNamesOf()).includes("feature-dev"));
    };

    it("dissolves the group as the × of its tab does, and takes no tab back to the strip", async () => {
      await popOutFeatureDev();
      const del = await mock("project_group_delete", [group("bugfix", "purple", "example-lib")]);
      const ended = await mock("orca_popout_end", null);
      await sendPopout({ kind: "close", tab: "group:feature-dev" });
      expect(await waitForCalls(ended, 1)).toEqual([{ tab: "group:feature-dev" }]);
      expect(await waitForCalls(del, 1)).toEqual([{ name: "feature-dev" }]);
      await browser.waitUntil(async () => (await ptabNamesOf()).join() === "example-web,bugfix");
      expect(await count(CARDS)).toBe(0);
    });

    it("shows a failure card and keeps the tab closed when the group cannot be dissolved (A-28)", async () => {
      await popOutFeatureDev();
      const del = await mock("project_group_delete", rejects("project-groups.json を書けません"));
      await mock("orca_popout_end", null);
      await sendPopout({ kind: "close", tab: "group:feature-dev" });
      await waitForCalls(del, 1);
      await waitForCard("project-groups.json を書けません");
      expect(await ptabNamesOf()).toEqual(["example-web", "bugfix"]);
    });
  });

  it("marks only the head of a group in a window of its own with an icon, and takes it off when the window is restored (A-46, #2253)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app", "example-lib");
    const marked = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-active-group")].filter((box) => box.querySelector(".orca-active-group-head .orca-active-group-away") !== null).map((box) => box.dataset.group));
    expect(await marked()).toEqual([]);
    await mock("orca_popout_open", "tab-1");
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
    await pickItem("別ウィンドウで開く");
    await browser.waitUntil(async () => (await marked()).join() === "feature-dev");
    const mark = '#orca-feed .orca-active-group[data-group="feature-dev"] .orca-active-group-head .orca-active-group-away';
    await expect($(mark)).toHaveAttribute("aria-label", "別ウィンドウ");
    await expect($(`${mark} svg`)).toExist();
    expect(await textsOf('#orca-feed .orca-active-group[data-group="feature-dev"] .orca-active-group-name')).toEqual(["feature-dev"]);
    expect(await count("#orca-feed .orca-active-group-away")).toBe(1);
    expect(await count("#orca-feed .orca-active .orca-active-group-away")).toBe(0);

    await mock("orca_popout_end", null);
    await sendPopout({ kind: "restore", tab: "group:feature-dev" });
    await browser.waitUntil(async () => (await marked()).length === 0);
    expect(await count("#orca-feed .orca-active-group-away")).toBe(0);
  });

  describe("the title of a group's window of its own (A-46, #2159)", () => {
    const popOutFeatureDev = async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-lib");
      const opened = await mock("orca_popout_open", "tab-1");
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      await waitForCalls(opened);
      await browser.waitUntil(async () => !(await ptabNamesOf()).includes("feature-dev"));
    };

    it("opens the window with the color of the group", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-lib");
      const opened = await mock("orca_popout_open", "tab-1");
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group="bugfix"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      const [sent] = (await waitForCalls(opened)) as { tab: PopoutTab }[];
      expect(sent.tab.content).toMatchObject({ kind: "group", groupName: "bugfix", color: "purple" });
    });

    it("saves the new name and color and gives the window the tab of the group under its new name, while the group stays out of the strip", async () => {
      await popOutFeatureDev();
      const update = await mock("project_group_update", [group("renamed-dev", "green", "example-app", "example-api"), GROUPS[1]]);
      const moved = await mock("orca_popout_update", null);
      await sendPopout({ kind: "groupEdit", tab: "group:feature-dev", name: "renamed-dev", color: "green" });
      expect(await waitForCalls(update)).toEqual([{ name: "feature-dev", newName: "renamed-dev", color: "green" }]);
      const [sent] = (await waitForCalls(moved)) as { was: string; tab: PopoutTab }[];
      expect(sent.was).toBe("group:feature-dev");
      expect(sent.tab).toMatchObject({
        tab: "group:renamed-dev",
        project: "group:renamed-dev",
        title: "renamed-dev",
        content: { kind: "group", groupId: "group:renamed-dev", groupName: "renamed-dev", color: "green" },
      });
      expect(await ptabNamesOf()).toEqual(["bugfix"]);
      const focused = await mock("orca_popout_focus", null);
      await $(`#orca-feed .orca-active[data-session="${claudeTab("example-app")}"]`).click();
      expect(await waitForCalls(focused)).toEqual([{ tab: "group:renamed-dev" }]);
    });

    it("changes only the color of the window when the name stays", async () => {
      await popOutFeatureDev();
      await mock("project_group_update", [group("feature-dev", "red", "example-app", "example-api"), GROUPS[1]]);
      const moved = await mock("orca_popout_update", null);
      await sendPopout({ kind: "groupEdit", tab: "group:feature-dev", name: "feature-dev", color: "red" });
      const [sent] = (await waitForCalls(moved)) as { was: string; tab: PopoutTab }[];
      expect(sent.was).toBe("group:feature-dev");
      expect(sent.tab).toMatchObject({ tab: "group:feature-dev", title: "feature-dev", content: { groupName: "feature-dev", color: "red" } });
    });

    it("makes a group of a single project's window by the edit, and gives the window the tab of that group", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-lib", "example-web");
      const opened = await mock("orca_popout_open", "tab-1");
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-project="proj_example-web"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      const [first] = (await waitForCalls(opened)) as { tab: PopoutTab }[];
      expect(first.tab.content).toMatchObject({ kind: "group", groupName: null, color: null });
      const create = await mock("project_group_create", [...GROUPS, group("web-work", "teal", "example-web")]);
      const moved = await mock("orca_popout_update", null);
      await sendPopout({ kind: "groupEdit", tab: first.tab.tab, name: "web-work", color: "teal" });
      expect(await waitForCalls(create)).toEqual([{ name: "web-work", color: "teal", projects: [{ environment: null, path: "/work/example-web" }] }]);
      const [sent] = (await waitForCalls(moved)) as { was: string; tab: PopoutTab }[];
      expect(sent.was).toBe(first.tab.tab);
      expect(sent.tab).toMatchObject({ tab: "group:web-work", title: "web-work", content: { kind: "group", groupName: "web-work", color: "teal" } });
    });

    it("shows the failure of the save on a card and leaves the window as it was", async () => {
      await popOutFeatureDev();
      await mock("project_group_update", rejects("グループ名「bugfix」はすでに使われています"));
      const moved = await mock("orca_popout_update", null);
      await sendPopout({ kind: "groupEdit", tab: "group:feature-dev", name: "bugfix", color: "red" });
      await waitForCard("グループ名「bugfix」はすでに使われています");
      expect(await callsOf(moved)).toEqual([]);
    });
  });

  it("opens non-development screens as unified feature tabs, splits right by edge drag with keyboard divider resize, and pops out lower tabs on outside drag (#2241, #2242, #2243)", async () => {
    await openOrca(all(), { project_groups: GROUPS });
    await open("example-app");
    // 1. Clicking another feature in left-nav opens it in the unified upper tab bar.
    await $("#nav-slack").click();
    await expect($('#orca-ptabs .orca-ptab[data-feature="slack"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");
    await expect($("#slack-screen")).toBeDisplayed();
    // 2. Dragging a group tab onto the right edge of the pane body splits right.
    await browser.execute((once) => {
      if (!window.__e2e_once__(once)) return;
      const tab = document.querySelector<HTMLElement>('#orca-ptabs .orca-ptab[data-group="feature-dev"]')!;
      const body = document.getElementById("orca-body")!.getBoundingClientRect();
      const r = tab.getBoundingClientRect();
      const sx = r.left + r.width / 2;
      const sy = r.top + r.height / 2;
      const tx = body.right - 20;
      const ty = body.top + body.height / 2;
      tab.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, clientX: sx, clientY: sy }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, buttons: 1, clientX: tx, clientY: ty }));
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, buttons: 0, clientX: tx, clientY: ty }));
    }, onceId());
    await waitForCount(".orca-gpane", 2);
    // 3. Divider supports keyboard resizing and ARIA valuenow.
    await expect($(".orca-gdivider")).toHaveAttribute("aria-valuenow", "50");
    await browser.execute(() => document.querySelector<HTMLElement>(".orca-gdivider")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
    await expect($(".orca-gdivider")).toHaveAttribute("aria-valuenow", "52");
    // 4. Dragging a lower-row development tab outside the window calls orca_popout_open with release position.
    const opened = await mock("orca_popout_open", "tab-1");
    await browser.execute((once) => {
      if (!window.__e2e_once__(once)) return;
      const tab = document.querySelector<HTMLElement>('.orca-gpane[data-gpane="p2"] .orca-tab')!;
      const r = tab.getBoundingClientRect();
      const sx = r.left + r.width / 2;
      const sy = r.top + r.height / 2;
      tab.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, clientX: sx, clientY: sy }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, buttons: 1, clientX: -30, clientY: -20, screenX: 150, screenY: 90 }));
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, buttons: 0, clientX: -30, clientY: -20, screenX: 150, screenY: 90 }));
    }, onceId());
    const calls = (await waitForCalls(opened, 1)) as { position?: { x: number; y: number } }[];
    expect(calls[0].position).toEqual({ x: 150, y: 90 });
    // 5. Closing the feature tab removes it from the unified bar.
    await $('#orca-ptabs .orca-ptab[data-feature="slack"] .orca-ptab-close').click();
    await expect($('#orca-ptabs .orca-ptab[data-feature="slack"]')).not.toExist();
  });

  describe("dropping an upper-row group tab on the work area of a pane body (A-57, #2275)", () => {
    // The work area is `.orca-work`: the body less the file pane and the rail, which sit in the same body.
    const dragToWork = (tab: string, from: "p1" | "p2", to: "p1" | "p2", share: number, hold = false) =>
      browser.execute(
        (name, fromPane, toPane, at, stay, once) => {
          if (!window.__e2e_once__(once)) return;
          const fire = (target: EventTarget, type: string, x: number, y: number) =>
            target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 17, isPrimary: true }));
          const btn = document.querySelector<HTMLElement>(`.orca-gpane[data-gpane="${fromPane}"] .orca-ptab[data-group="${name}"] .orca-ptab-btn`)!;
          const r = btn.getBoundingClientRect();
          const work = document.querySelector(`.orca-gpane[data-gpane="${toPane}"] .orca-work`)!.getBoundingClientRect();
          const tx = work.left + work.width * at;
          const ty = work.top + work.height / 2;
          fire(btn, "pointerdown", r.left + r.width / 2, r.top + r.height / 2);
          fire(document, "pointermove", tx, ty);
          if (!stay) fire(document, "pointerup", tx, ty);
        },
        tab,
        from,
        to,
        share,
        hold,
        onceId(),
      );
    const namesIn = (pane: "p1" | "p2") => textsOf(`.orca-gpane[data-gpane="${pane}"] .orca-ptab:not([data-feature]) .orca-ptab-title`);

    it("draws the frame on the right half of the work area and splits when the tab is released there", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-lib");
      await dragToWork("bugfix", "p1", "p1", 0.6, true);
      await expect($(".orca-drop.orca-drop-split")).toBeDisplayed();
      // Not getBoundingClientRect: the frame keeps the transform of drop-pulse (scale .98) while the window is not shown, so its inline left and width are read.
      const [left, width, work] = await browser.execute(() => {
        const frame = document.querySelector<HTMLElement>(".orca-drop-split")!;
        const area = document.querySelector('.orca-gpane[data-gpane="p1"] .orca-work')!.getBoundingClientRect();
        return [parseFloat(frame.style.left), parseFloat(frame.style.width), { right: area.right, width: area.width }] as const;
      });
      expect(Math.abs(left + width - work.right)).toBeLessThanOrEqual(1);
      expect(Math.abs(width - work.width / 2)).toBeLessThanOrEqual(1);
      await browser.execute(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      await waitForCount(".orca-drop", 0);
      expect(await count(".orca-gpane")).toBe(1);
      await dragToWork("bugfix", "p1", "p1", 0.6);
      await waitForCount(".orca-gpane", 2);
      await expect($('.orca-gpane[data-gpane="p2"] .orca-ptab[data-group="bugfix"]')).toExist();
    });

    it("splits when the tab is dragged onto the right tool rail (#2297)", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-lib");
      await expect($("#orca-rail")).toBeDisplayed();
      const dropShown = await browser.execute((once) => {
        if (!window.__e2e_once__(once)) return false;
        const fire = (target: EventTarget, type: string, x: number, y: number) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 17, isPrimary: true }));
        const btn = document.querySelector<HTMLElement>('.orca-gpane[data-gpane="p1"] .orca-ptab[data-group="bugfix"] .orca-ptab-btn')!;
        const r = btn.getBoundingClientRect();
        const rail = document.getElementById("orca-rail")!.getBoundingClientRect();
        const tx = rail.left + rail.width / 2;
        const ty = rail.top + rail.height / 2;
        fire(btn, "pointerdown", r.left + r.width / 2, r.top + r.height / 2);
        fire(document, "pointermove", tx, ty);
        const shown = document.querySelector(".orca-drop.orca-drop-split") !== null;
        fire(document, "pointerup", tx, ty);
        return shown;
      }, onceId());
      expect(dropShown).toBe(true);
      await waitForCount(".orca-gpane", 2);
      await expect($('.orca-gpane[data-gpane="p2"] .orca-ptab[data-group="bugfix"]')).toExist();
    });

    it("splits when a feature tab (Todo) is dragged horizontally into the empty right half of the upper tab bar (#2300)", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app");
      await $("#nav-todo").click();
      await expect($('.orca-gpane[data-gpane="p1"] .orca-ptab[data-feature="todo"]')).toExist();
      const dropShown = await browser.execute((once) => {
        if (!window.__e2e_once__(once)) return false;
        const fire = (target: EventTarget, type: string, x: number, y: number) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 17, isPrimary: true }));
        const btn = document.querySelector<HTMLElement>('.orca-gpane[data-gpane="p1"] .orca-ptab[data-feature="todo"] .orca-ptab-btn')!;
        const r = btn.getBoundingClientRect();
        const bar = document.getElementById("orca-ptabbar")!.getBoundingClientRect();
        const tx = bar.left + bar.width * 0.8;
        const ty = bar.top + bar.height / 2;
        fire(btn, "pointerdown", r.left + r.width / 2, r.top + r.height / 2);
        fire(document, "pointermove", tx, ty);
        const shown = document.querySelector(".orca-drop.orca-drop-split") !== null;
        fire(document, "pointerup", tx, ty);
        return shown;
      }, onceId());
      expect(dropShown).toBe(true);
      await waitForCount(".orca-gpane", 2);
      await expect($('.orca-gpane[data-gpane="p2"] .orca-ptab[data-feature="todo"]')).toExist();
    });

    it("does not split on the left half of the upper tab bar or over the plus button, and still reorders onto the plus button (#2300)", async () => {
      await openOrca(all(), { project_groups: GROUPS, orca_files_list: { entries: [], total: 0 }, orca_files_ignored: [] });
      await open("example-app", "example-lib");
      await $("#orca-rail-mode-files").click();
      await expect($("#orca-files")).toBeDisplayed();
      const leftHalfSplit = await browser.execute((once) => {
        if (!window.__e2e_once__(once)) return true;
        const fire = (target: EventTarget, type: string, x: number, y: number) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 17, isPrimary: true }));
        const btn = document.querySelector<HTMLElement>('.orca-gpane[data-gpane="p1"] .orca-ptab[data-group="bugfix"] .orca-ptab-btn')!;
        const r = btn.getBoundingClientRect();
        const bar = document.getElementById("orca-ptabbar")!.getBoundingClientRect();
        const tx = bar.left + bar.width * 0.45;
        const ty = bar.top + bar.height / 2;
        fire(btn, "pointerdown", r.left + r.width / 2, r.top + r.height / 2);
        fire(document, "pointermove", tx, ty);
        const shown = document.querySelector(".orca-drop.orca-drop-split") !== null;
        fire(document, "pointerup", tx, ty);
        return shown;
      }, onceId());
      expect(leftHalfSplit).toBe(false);
      expect(await count(".orca-gpane")).toBe(1);
      // Dragging the first tab onto `.orca-pplus` reorders it to the end without splitting.
      await browser.execute((once) => {
        if (!window.__e2e_once__(once)) return;
        const fire = (target: EventTarget, type: string, x: number, y: number) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 17, isPrimary: true }));
        const btn = document.querySelector<HTMLElement>('.orca-gpane[data-gpane="p1"] .orca-ptab[data-group="feature-dev"] .orca-ptab-btn')!;
        const r = btn.getBoundingClientRect();
        const plus = document.querySelector<HTMLElement>("#orca-ptabbar .orca-pplus")!.getBoundingClientRect();
        const tx = plus.left + plus.width / 2;
        const ty = plus.top + plus.height / 2;
        fire(btn, "pointerdown", r.left + r.width / 2, r.top + r.height / 2);
        fire(document, "pointermove", tx, ty);
        fire(document, "pointerup", tx, ty);
      }, onceId());
      expect(await count(".orca-gpane")).toBe(1);
      expect(await namesIn("p1")).toEqual(["bugfix", "feature-dev"]);
    });

    it("does not split when the tab is released on the left half of the work area", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-lib");
      await dragToWork("bugfix", "p1", "p1", 0.3, true);
      expect(await count(".orca-drop")).toBe(0);
      await browser.execute(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      await dragToWork("bugfix", "p1", "p1", 0.3);
      expect(await count(".orca-drop")).toBe(0);
      expect(await count(".orca-gpane")).toBe(1);
    });

    it("moves the tab to the end of the other pane when it is released on that pane's body, and does nothing on its own pane's body", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-web", "example-lib");
      await dragToWork("bugfix", "p1", "p1", 0.8);
      await waitForCount(".orca-gpane", 2);
      expect(await namesIn("p1")).toEqual(["feature-dev", "example-web"]);
      expect(await namesIn("p2")).toEqual(["bugfix"]);
      await dragToWork("bugfix", "p2", "p2", 0.5, true);
      expect(await count(".orca-drop")).toBe(0);
      await dragToWork("bugfix", "p2", "p2", 0.5);
      expect(await namesIn("p1")).toEqual(["feature-dev", "example-web"]);
      expect(await namesIn("p2")).toEqual(["bugfix"]);
      await dragToWork("feature-dev", "p1", "p2", 0.1, true);
      await expect($(".orca-drop:not(.orca-drop-split):not(.orca-drop-line)")).toBeDisplayed();
      await dragToWork("feature-dev", "p1", "p2", 0.1);
      await browser.waitUntil(async () => (await namesIn("p2")).length === 2);
      expect(await namesIn("p1")).toEqual(["example-web"]);
      expect(await namesIn("p2")).toEqual(["bugfix", "feature-dev"]);
    });

    it("keeps shared DOM elements alive across repeated split and collapse cycles for both dev and feature tabs (#2288)", async () => {
      await openOrca(all(), { project_groups: GROUPS });
      await open("example-app", "example-lib");

      const dragTabToBody = (selector: string, from: "p1" | "p2", to: "p1" | "p2", share: number) =>
        browser.execute(
          (tabSel, fromPane, toPane, at, once) => {
            if (!window.__e2e_once__(once)) return;
            const fire = (target: EventTarget, type: string, x: number, y: number) =>
              target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 17, isPrimary: true }));
            const btn = document.querySelector<HTMLElement>(`.orca-gpane[data-gpane="${fromPane}"] ${tabSel} .orca-ptab-btn`)!;
            const r = btn.getBoundingClientRect();
            const body = document.querySelector(`.orca-gpane[data-gpane="${toPane}"] .orca-gpane-body`)!.getBoundingClientRect();
            const tx = body.left + body.width * at;
            const ty = body.top + body.height / 2;
            fire(btn, "pointerdown", r.left + r.width / 2, r.top + r.height / 2);
            fire(document, "pointermove", tx, ty);
            fire(document, "pointerup", tx, ty);
          },
          selector,
          from,
          to,
          share,
          onceId(),
        );

      // Split a dev tab to p2 and drag it back to p1 twice.
      for (let round = 0; round < 2; round++) {
        await dragToWork("bugfix", "p1", "p1", 0.8);
        await waitForCount(".orca-gpane", 2);
        await dragTabToBody('.orca-ptab[data-group="bugfix"]', "p2", "p1", 0.5);
        await waitForCount(".orca-gpane", 1);
        const alive = await browser.execute(() => ({
          filesSplit: document.getElementById("orca-files-split") !== null,
          files: document.getElementById("orca-files") !== null,
          rail: document.getElementById("orca-rail") !== null,
        }));
        expect(alive).toEqual({ filesSplit: true, files: true, rail: true });
      }

      // Split a feature tab (mail) to p2, drag it back to p1, and verify subsequent split still works.
      await $("#nav-mail").click();
      await browser.execute(
        (id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-feature="mail"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })),
        onceId(),
      );
      await browser.waitUntil(async () => (await count('.menu[role="menu"] button')) > 0);
      await pickItem("右に分割");
      await waitForCount(".orca-gpane", 2);
      await dragTabToBody('.orca-ptab[data-feature="mail"]', "p2", "p1", 0.5);
      await waitForCount(".orca-gpane", 1);
      expect(await browser.execute(() => document.getElementById("mail-screen") !== null)).toBe(true);

      await dragTabToBody('.orca-ptab[data-group="bugfix"]', "p1", "p1", 0.8);
      await waitForCount(".orca-gpane", 2);
      await expect($('.orca-gpane[data-gpane="p2"] .orca-ptab[data-group="bugfix"]')).toExist();
    });

    describe("the line of the drag in the app's log (A-57, A-28, #2362)", () => {
      const dragLines = async () => (await logged()).filter((l) => l.source === "orca-tab-drag");

      it("writes an info line with end=up-split and split=ok when a drop splits", async () => {
        await openOrca(all(), { project_groups: GROUPS });
        await open("example-app", "example-lib");
        await dragToWork("bugfix", "p1", "p1", 0.6);
        await waitForCount(".orca-gpane", 2);
        const line = await waitForLog("end=up-split");
        expect(line.source).toBe("orca-tab-drag");
        expect(line.level).toBe("info");
        expect(line.message).toContain("split=ok");
        expect(line.message).toContain("drop=split");
        expect(line.message.length).toBeLessThanOrEqual(500);
      });

      it("writes an info line with end=up-none and why=outside-zone for a release on the left half of the work area", async () => {
        await openOrca(all(), { project_groups: GROUPS });
        await open("example-app", "example-lib");
        await dragToWork("bugfix", "p1", "p1", 0.3);
        const line = await waitForLog("end=up-none");
        expect(line.level).toBe("info");
        expect(line.message).toContain("why=outside-zone");
        expect(line.message).toContain("hint=none");
        expect(await count(".orca-gpane")).toBe(1);
      });

      it("writes a warn line with end=pointercancel when a drag past the threshold is cancelled", async () => {
        await openOrca(all(), { project_groups: GROUPS });
        await open("example-app", "example-lib");
        await dragToWork("bugfix", "p1", "p1", 0.6, true);
        await browser.execute(() => document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 17 })));
        const line = await waitForLog("end=pointercancel");
        expect(line.source).toBe("orca-tab-drag");
        expect(line.level).toBe("warn");
        expect(line.message).toContain("hint=split");
        expect(line.message).toContain("drop=-");
        expect(await count(".orca-gpane")).toBe(1);
      });

      it("splits at a pointermove whose primary button is up, writes end=move-split, and does nothing more at the pointerup that follows (#2364)", async () => {
        await openOrca(all(), { project_groups: GROUPS });
        await open("example-app", "example-lib");
        await dragToWork("bugfix", "p1", "p1", 0.6, true);
        await browser.execute((once) => {
          if (!window.__e2e_once__(once)) return;
          const work = document.querySelector('.orca-gpane[data-gpane="p1"] .orca-work')!.getBoundingClientRect();
          document.dispatchEvent(
            new PointerEvent("pointermove", { bubbles: true, cancelable: true, clientX: work.left + work.width * 0.6, clientY: work.top + work.height / 2, button: 0, buttons: 0, pointerId: 17, isPrimary: true }),
          );
        }, onceId());
        await waitForCount(".orca-gpane", 2);
        await expect($('.orca-gpane[data-gpane="p2"] .orca-ptab[data-group="bugfix"]')).toExist();
        const line = await waitForLog("end=move-split");
        expect(line.level).toBe("info");
        expect(line.message).toContain("split=ok");
        expect(line.message).toContain("drop=split");
        expect(line.message).toContain("btn=0");
        await browser.execute((once) => {
          if (!window.__e2e_once__(once)) return;
          const work = document.querySelector('.orca-gpane[data-gpane="p2"] .orca-work')!.getBoundingClientRect();
          document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, clientX: work.left + work.width * 0.6, clientY: work.top + work.height / 2, button: 0, buttons: 0, pointerId: 17, isPrimary: true }));
        }, onceId());
        await settle();
        expect(await count(".orca-gpane")).toBe(2);
        expect(await dragLines()).toHaveLength(1);
      });

      it("writes no line for a plain click on a tab", async () => {
        await openOrca(all(), { project_groups: GROUPS });
        await open("example-app", "example-lib");
        await $('.orca-gpane[data-gpane="p1"] .orca-ptab[data-group="feature-dev"] .orca-ptab-btn').click();
        expect(await dragLines()).toEqual([]);
        // A drag after it writes its own line, so the empty list above is not a log that was never written.
        await dragToWork("bugfix", "p1", "p1", 0.3);
        await waitForLog("end=up-none");
        expect(await dragLines()).toHaveLength(1);
      });
    });
  });

  const rightClickTab = (selector: string) =>
    browser.execute(
      (sel, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector<HTMLElement>(sel)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
      },
      selector,
      onceId(),
    );

  describe("tool rail in unfocused dev pane when split (A-18, A-57, #2293)", () => {
    it("shows the tool rail on both dev panes when split, and clicking a button on the unfocused pane focuses it and opens the file pane there", async () => {
      await openOrca(all(), { project_groups: GROUPS, orca_files_list: { entries: [], total: 0 }, orca_files_ignored: [] });
      await open("example-app", "example-lib");
      await $('.orca-ptab[data-group="feature-dev"] .orca-ptab-btn').click();
      await rightClickTab('.orca-ptab[data-group="bugfix"] .orca-ptab-btn');
      await browser.waitUntil(async () => (await count('.menu[role="menu"] button')) > 0);
      await pickItem("右に分割");
      await waitForCount(".orca-gpane", 2);

      // p2 is focused with #orca-rail; p1 is unfocused with .orca-rail-aux.
      await expect($('.orca-gpane[data-gpane="p2"].focused')).toExist();
      await expect($('.orca-gpane[data-gpane="p2"] #orca-rail')).toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p2"] .orca-rail-aux')).not.toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p1"] .orca-rail-aux')).toBeDisplayed();
      const auxButtons = await browser.execute(() =>
        [...document.querySelectorAll<HTMLElement>('.orca-gpane[data-gpane="p1"] .orca-rail-aux .orca-rail-btn')].map((b) => ({
          id: b.id,
          mode: b.dataset.mode,
          pressed: b.getAttribute("aria-pressed"),
        })),
      );
      expect(auxButtons).toEqual([
        { id: "", mode: "files", pressed: "false" },
        { id: "", mode: "history", pressed: "false" },
        { id: "", mode: "server", pressed: "false" },
        { id: "", mode: "sessions", pressed: "false" },
      ]);

      // Clicking files on p1's aux rail focuses p1 and opens #orca-files there.
      await $('.orca-gpane[data-gpane="p1"] .orca-rail-aux .orca-rail-btn[data-mode="files"]').click();
      await expect($('.orca-gpane[data-gpane="p1"].focused')).toExist();
      await expect($('.orca-gpane[data-gpane="p1"] #orca-files')).toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p1"] #orca-rail')).toBeDisplayed();
      await expect($("#orca-rail-mode-files")).toHaveAttribute("aria-pressed", "true");
      await expect($('.orca-gpane[data-gpane="p1"] .orca-rail-aux')).not.toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p2"] .orca-rail-aux')).toBeDisplayed();

      // Clicking files on p2's aux rail while files is already open focuses p2 and keeps #orca-files open for p2's project.
      const list = await mock("orca_files_list", { entries: [], total: 0 });
      await $('.orca-gpane[data-gpane="p2"] .orca-rail-aux .orca-rail-btn[data-mode="files"]').click();
      await expect($('.orca-gpane[data-gpane="p2"].focused')).toExist();
      await expect($('.orca-gpane[data-gpane="p2"] #orca-files')).toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p2"] #orca-rail')).toBeDisplayed();
      await expect($("#orca-rail-mode-files")).toHaveAttribute("aria-pressed", "true");
      await expect($('.orca-gpane[data-gpane="p2"] .orca-rail-aux')).not.toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p1"] .orca-rail-aux')).toBeDisplayed();
      const calls = (await waitForCalls(list)) as { path: string }[];
      expect(calls.some((c) => c.path === "/work/example-lib")).toBe(true);
    });

    it("does not show .orca-rail-aux on a pane showing a feature tab", async () => {
      await openOrca(all(), { project_groups: GROUPS, todo_list: todoData() });
      await open("example-app");
      await $("#nav-todo").click();
      await expect($('.orca-ptab[data-feature="todo"]')).toExist();
      await rightClickTab('.orca-ptab[data-feature="todo"] .orca-ptab-btn');
      await browser.waitUntil(async () => (await count('.menu[role="menu"] button')) > 0);
      await pickItem("右に分割");
      await waitForCount(".orca-gpane", 2);
      await $('.orca-gpane[data-gpane="p1"] .orca-ptab[data-group="feature-dev"] .orca-ptab-btn').click();

      await expect($('.orca-gpane[data-gpane="p1"].focused')).toExist();
      await expect($('.orca-gpane[data-gpane="p1"] #orca-rail')).toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p1"] .orca-rail-aux')).not.toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p2"] .orca-rail-aux')).not.toBeDisplayed();
      expect(await count('.orca-gpane[data-gpane="p2"] #orca-rail')).toBe(0);
    });
  });

  describe("feature tab popout (A-46, A-57, #2302)", () => {
    it("pops out the Todo feature tab via context menu, focuses on #nav-todo click, returns on restore, and stays closed on close", async () => {
      await openOrca(all(), { project_groups: GROUPS, todo_list: todoData() });
      await open("example-app");
      await $("#nav-todo").click();
      await expect($('.orca-ptab[data-feature="todo"]')).toExist();

      const opened = await mock("orca_popout_open", "tab-1");
      await rightClickTab('.orca-ptab[data-feature="todo"] .orca-ptab-btn');
      await browser.waitUntil(async () => (await count('.menu[role="menu"] button')) > 0);
      await pickItem("別ウィンドウで開く");
      const [call] = (await waitForCalls(opened, 1)) as { tab: PopoutTab }[];
      expect(call.tab).toEqual({
        tab: "feat:todo",
        project: "__feature__",
        title: "Todo",
        status: "done",
        label: "",
        environment: null,
        files: null,
        content: { kind: "feature", feature: "todo" },
      });
      await waitForCount('.orca-ptab[data-feature="todo"]', 0);
      await expect($("#todo")).not.toBeDisplayed();

      // Clicking #nav-todo while popped out focuses the popout instead of opening a main-window tab.
      const focused = await mock("orca_popout_focus", null);
      await $("#nav-todo").click();
      expect(await waitForCalls(focused, 1)).toEqual([{ tab: "feat:todo" }]);
      expect(await count('.orca-ptab[data-feature="todo"]')).toBe(0);
      await expect($("#todo")).not.toBeDisplayed();

      // Restore brings the Todo feature tab back and activates it.
      const ended = await mock("orca_popout_end", null);
      await sendPopout({ kind: "restore", tab: "feat:todo" });
      expect(await waitForCalls(ended, 1)).toEqual([{ tab: "feat:todo" }]);
      await waitForCount('.orca-ptab[data-feature="todo"]', 1);
      await expect($('.orca-ptab[data-feature="todo"] .orca-ptab-btn')).toHaveAttribute("aria-selected", "true");
      await expect($("#todo")).toBeDisplayed();

      // Pop out again and close: ends window without returning tab to strip; clicking #nav-todo reopens it in main.
      await rightClickTab('.orca-ptab[data-feature="todo"] .orca-ptab-btn');
      await browser.waitUntil(async () => (await count('.menu[role="menu"] button')) > 0);
      await pickItem("別ウィンドウで開く");
      await waitForCalls(opened, 2);
      await waitForCount('.orca-ptab[data-feature="todo"]', 0);

      await sendPopout({ kind: "close", tab: "feat:todo" });
      expect(await waitForCalls(ended, 2)).toEqual([{ tab: "feat:todo" }, { tab: "feat:todo" }]);
      expect(await count('.orca-ptab[data-feature="todo"]')).toBe(0);

      await $("#nav-todo").click();
      await waitForCount('.orca-ptab[data-feature="todo"]', 1);
      await expect($("#todo")).toBeDisplayed();
    });

    for (const feature of ["mail", "calendar", "slack", "database", "jira"] as const) {
      it(`offers 「別ウィンドウで開く」 on the ${feature} feature tab and pops it out (#2303)`, async () => {
        await openOrca(all(), { project_groups: GROUPS });
        await open("example-app");
        await $(`#nav-${feature}`).click();
        await expect($(`.orca-ptab[data-feature="${feature}"]`)).toExist();

        const opened = await mock("orca_popout_open", "tab-1");
        await rightClickTab(`.orca-ptab[data-feature="${feature}"] .orca-ptab-btn`);
        await browser.waitUntil(async () => (await count('.menu[role="menu"] button')) > 0);
        await pickItem("別ウィンドウで開く");
        const [call] = (await waitForCalls(opened, 1)) as { tab: PopoutTab }[];
        expect(call.tab).toMatchObject({ tab: `feat:${feature}`, project: "__feature__", content: { kind: "feature", feature } });
        await waitForCount(`.orca-ptab[data-feature="${feature}"]`, 0);
      });
    }

    it("asks before the database feature tab leaves its pane while a records tab holds a change, keeps the tab on キャンセル and pops it out on 捨てる (#2304, D-10)", async () => {
      const page = databaseRecords(["id", "name"], [[databaseCell("1", "number"), databaseCell("Alice")]], {
        key: ["id"],
        summary: "1–1 行目",
        edits: [{ canChange: true, cells: [true, true] }],
      });
      await openOrca(all(), {
        project_groups: GROUPS,
        database_profiles: [databaseProfile("p1", "Example direct")],
        database_connect: ["shop"],
        database_tables: [databaseTable("users")],
        database_records: page,
      });
      await open("example-app");
      await $("#nav-database").click();
      await expect($('.orca-ptab[data-feature="database"]')).toExist();
      await waitForCount("#database-side-feed .database-item", 1);
      await $('#database-side-feed [data-key="p1"]').click();
      await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
      await $('#database-side-feed [data-key="p1/d/shop"]').click();
      await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 1);
      await $('#database-side-feed [data-key="p1/d/shop/t/users"]').click();
      await expect($("#database-work .database-range")).toHaveText("1–1 行目");
      await browser.execute((once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector("#database-work .database-grid tbody tr:nth-child(1) td:nth-child(3)")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      }, onceId());
      await $("#database-work .database-cell input").waitForExist();
      await $("#database-work .database-cell input").setValue("Alicia");
      await browser.keys("Enter");
      await expect($("#database-work .database-changes")).toHaveText("変更 1 件");

      const opened = await mock("orca_popout_open", "tab-1");
      const popOutFromTab = async () => {
        await rightClickTab('.orca-ptab[data-feature="database"] .orca-ptab-btn');
        await browser.waitUntil(async () => (await count('.menu[role="menu"] button')) > 0);
        await pickItem("別ウィンドウで開く");
        await expect($('.pop[role="alertdialog"]')).toBeDisplayed();
      };
      await popOutFromTab();
      await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
      await expect($('.pop[role="alertdialog"]')).not.toExist();
      expect(await callsOf(opened)).toEqual([]);
      await expect($('.orca-ptab[data-feature="database"]')).toExist();
      await expect($("#database-work .database-changes")).toHaveText("変更 1 件");

      await popOutFromTab();
      await $('.pop[role="alertdialog"] .text-btn.danger').click();
      const [call] = (await waitForCalls(opened, 1)) as { tab: PopoutTab }[];
      expect(call.tab).toMatchObject({ tab: "feat:database", project: "__feature__", content: { kind: "feature", feature: "database" } });
      await waitForCount('.orca-ptab[data-feature="database"]', 0);
    });

    it("pops out the Todo feature tab at the release position when dragged outside the window", async () => {
      await openOrca(all(), { project_groups: GROUPS, todo_list: todoData() });
      await open("example-app");
      await $("#nav-todo").click();
      await expect($('.orca-ptab[data-feature="todo"]')).toExist();

      const opened = await mock("orca_popout_open", "tab-1");
      await browser.execute((once) => {
        if (!window.__e2e_once__(once)) return;
        const fire = (target: EventTarget, type: string, x: number, y: number, sx: number, sy: number) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, screenX: sx, screenY: sy, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 19, isPrimary: true }));
        const fromBtn = document.querySelector<HTMLElement>('.orca-ptab[data-feature="todo"] .orca-ptab-btn')!;
        const rect = fromBtn.getBoundingClientRect();
        fire(fromBtn, "pointerdown", rect.left + rect.width / 2, rect.top + rect.height / 2, 0, 0);
        const x = window.innerWidth + 40;
        const y = rect.top + rect.height / 2;
        fire(document, "pointermove", x, y, window.screenX + x, window.screenY + y);
        fire(document, "pointerup", x, y, 1111, 222);
      }, onceId());
      const [sent] = (await waitForCalls(opened, 1)) as { tab: PopoutTab; position?: { x: number; y: number } }[];
      expect(sent.position).toEqual({ x: 1111, y: 222 });
      expect(sent.tab).toMatchObject({ tab: "feat:todo", project: "__feature__", content: { kind: "feature", feature: "todo" } });
      await waitForCount('.orca-ptab[data-feature="todo"]', 0);
    });
  });

  const ptabNamesOf = () => textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title");
});
