import { boot, callsOf, CARD, claudeReady, copiedTexts, count, holds, inbox, mock, onceId, openTodo, rejects, release, stubClipboard, textsOf, todoData, waitForCalls, waitForCount } from "../support";

// A press as a mouse makes it. WebDriver's element click sends no pointerdown, which is what closes a popover (as in calendar.e2e.ts).
const press = (target: ChainablePromiseElement) => browser.action("pointer").move({ origin: target }).down().up().perform();

const toggleOf = (id: string) => $(`#todo-projects .proj-line:has(.proj[data-view="${id}"]) .toggle`);
const projectOf = (id: string) => $(`#todo-projects .proj[data-view="${id}"]`);

// Records every row and project that gets the drop mark from now on (a task's ID or a project's view), since the mark is gone when the drag ends.
const watchDrops = () =>
  browser.execute((id) => {
    if (!window.__e2e_once__(id)) return;
    const w = window as unknown as { __drops__: string[] };
    w.__drops__ = [];
    new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target as HTMLElement;
        if (el.classList.contains("drop")) w.__drops__.push(el.dataset.id ?? el.dataset.view ?? "");
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });
  }, onceId());
const dropsSeen = () => browser.execute(() => (window as unknown as { __drops__: string[] }).__drops__);

describe("todo projects", () => {
  const MENU = '.menu[role="menu"]';
  const projectRow = (id: string) => `#todo-projects .proj[data-view="${id}"]`;
  const rightClick = (selector: string) =>
    browser.execute(
      (s, once) => {
        if (!window.__e2e_once__(once)) return;
        const el = document.querySelector(s)!;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + 10, clientY: r.top + 10 }));
      },
      selector,
      onceId(),
    );
  const without = (...ids: string[]) => {
    const data = todoData();
    data.projects = data.projects.filter((p) => !ids.includes(p.id));
    data.tasks = data.tasks.filter((t) => !ids.includes(t.projectId));
    return data;
  };
  const projectNames = () => textsOf("#todo-projects .proj-line .name");

  it("opens a menu of リンクをコピー, 名前を変更, 移動, アーカイブ and 削除 on a project, リンクをコピー only on インボックス, and none on 今日", async () => {
    await openTodo();
    await rightClick(projectRow("p4"));
    await expect($(MENU)).toBeDisplayed();
    expect(await textsOf(`${MENU} > button`)).toEqual(["Homeのリンクをコピー", "名前を変更", "移動", "アーカイブ", "削除"]);
    await expect($(`${MENU} > button:nth-child(5)`)).toHaveElementClass("danger");
    await browser.keys("Escape");
    await expect($(MENU)).not.toExist();
    await rightClick(projectRow("inbox"));
    await expect($(MENU)).toBeDisplayed();
    expect(await textsOf(`${MENU} > button`)).toEqual(["インボックスのリンクをコピー"]);
    await browser.keys("Escape");
    await expect($(MENU)).not.toExist();
    await rightClick(projectRow("today"));
    await expect($(MENU)).not.toExist();
  });

  it("copies a project link from the header … menu and the project list menu, and hides them when 今日 or url is empty (#2620)", async () => {
    await openTodo();
    await stubClipboard();
    // 今日 hides #todo-project-more
    await expect($("#todo-project-more")).not.toBeDisplayed();
    // インボックス shows #todo-project-more and copies its URL
    await projectOf("inbox").click();
    await expect($("#todo-project-more")).toBeDisplayed();
    await $("#todo-project-more").click();
    await expect($(MENU)).toBeDisplayed();
    expect(await textsOf(`${MENU} > button`)).toEqual(["インボックスのリンクをコピー"]);
    await $(`${MENU} > button:nth-child(1)`).click();
    expect(await copiedTexts()).toEqual(["https://app.todoist.com/app/project/p0"]);
    await expect($(".toast")).toHaveText("リンクをコピーしました");
    // A normal project copies from the header … menu and right-click menu
    await projectOf("p4").click();
    await $("#todo-project-more").click();
    expect(await textsOf(`${MENU} > button`)).toEqual(["Homeのリンクをコピー"]);
    await $(`${MENU} > button:nth-child(1)`).click();
    await rightClick(projectRow("p1"));
    await $(`${MENU} > button:nth-child(1)`).click();
    expect(await copiedTexts()).toEqual([
      "https://app.todoist.com/app/project/p0",
      "https://app.todoist.com/app/project/p4",
      "https://app.todoist.com/app/project/p1",
    ]);
    // Custom API (empty url) hides #todo-project-more and omits the link copy item
    const custom = todoData();
    for (const p of custom.projects) p.url = "";
    await boot({ inbox: inbox(), todoist_load: custom, claude_status: claudeReady });
    await $("#nav-todo").click();
    await waitForCount("#todo-list li.task", 1);
    await projectOf("inbox").click();
    await expect($("#todo-project-more")).not.toBeDisplayed();
    await rightClick(projectRow("inbox"));
    await expect($(MENU)).not.toExist();
    await projectOf("p4").click();
    await expect($("#todo-project-more")).not.toBeDisplayed();
    await rightClick(projectRow("p4"));
    expect(await textsOf(`${MENU} > button`)).toEqual(["名前を変更", "移動", "アーカイブ", "削除"]);
  });

  const RENAME_FIELD = "#todo-projects .proj-rename-input";

  it("renames a project inline from 名前を変更 on Enter and calls todoist_update_project with the trimmed name", async () => {
    await openTodo();
    const renamed = todoData();
    renamed.projects.find((p) => p.id === "p4")!.name = "Personal";
    const update = await mock("todoist_update_project", true);
    await mock("todoist_load", renamed);
    await projectOf("p4").click();
    await expect($("#todo-title")).toHaveText("Home");
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(2)`).click();
    await expect($(RENAME_FIELD)).toBeDisplayed();
    await expect($(RENAME_FIELD)).toHaveAttribute("aria-label", "プロジェクトの名前");
    await expect($(RENAME_FIELD)).not.toHaveAttribute("placeholder");
    await expect($(RENAME_FIELD)).toHaveValue("Home");
    await $(RENAME_FIELD).setValue("  Personal  ");
    await browser.keys("Enter");
    expect(await waitForCalls(update)).toEqual([{ id: "p4", name: "Personal" }]);
    await expect($(RENAME_FIELD)).not.toExist();
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch", "Personal"]);
    await expect($("#todo-title")).toHaveText("Personal");
  });

  it("cancels renaming a project on Escape without calling todoist_update_project", async () => {
    await openTodo();
    const update = await mock("todoist_update_project", true);
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(2)`).click();
    await expect($(RENAME_FIELD)).toBeDisplayed();
    await $(RENAME_FIELD).setValue("Personal");
    await browser.keys("Escape");
    await expect($(RENAME_FIELD)).not.toExist();
    expect(await callsOf(update)).toEqual([]);
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch", "Home"]);
  });

  it("does not call todoist_update_project when the renamed project name is blank or unchanged", async () => {
    await openTodo();
    const update = await mock("todoist_update_project", true);
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(2)`).click();
    await $(RENAME_FIELD).setValue("   ");
    await browser.keys("Enter");
    await expect($(RENAME_FIELD)).not.toExist();
    expect(await callsOf(update)).toEqual([]);
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch", "Home"]);
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(2)`).click();
    await $(RENAME_FIELD).setValue("  Home  ");
    await browser.keys("Enter");
    await expect($(RENAME_FIELD)).not.toExist();
    expect(await callsOf(update)).toEqual([]);
  });

  it("reverts the project name and shows the error when renaming fails", async () => {
    await openTodo();
    const update = await mock("todoist_update_project", rejects("Todoist に接続できません"));
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(2)`).click();
    await $(RENAME_FIELD).setValue("Personal");
    await browser.keys("Enter");
    await waitForCalls(update);
    await browser.waitUntil(async () => (await projectNames()).includes("Home"), { timeoutMsg: "Home did not come back" });
    await expect($(CARD)).toHaveText(expect.stringContaining("Todoist に接続できません"));
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch", "Home"]);
  });

  it("archives the project at once with todoist_archive_project and the project id, and asks for no confirmation", async () => {
    await openTodo();
    const archive = await mock("todoist_archive_project", true);
    await mock("todoist_load", without("p4"));
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(4)`).click();
    expect(await waitForCalls(archive)).toEqual([{ id: "p4" }]);
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch"]);
  });

  it("takes the sub-projects and the tasks of an archived project out of the list too, and goes back to 今日 when one of them was open", async () => {
    await openTodo();
    const archive = await mock("todoist_archive_project", true);
    await mock("todoist_load", holds);
    await projectOf("p3").click();
    await expect($("#todo-title")).toHaveText("Sketch");
    await rightClick(projectRow("p1"));
    await $(`${MENU} > button:nth-child(4)`).click();
    expect(await waitForCalls(archive)).toEqual([{ id: "p1" }]);
    expect(await projectNames()).toEqual(["Home"]);
    await expect($("#todo-title")).toHaveText("今日");
    expect(await count("#todo-list li.task")).toBe(0);
  });

  it("asks before deleting, and calls todoist_delete_project with the project id only when 削除 of the question is pressed", async () => {
    await openTodo();
    const del = await mock("todoist_delete_project", true);
    await mock("todoist_load", without("p4"));
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(5)`).click();
    await expect($('.pop[role="alertdialog"]')).toBeDisplayed();
    await expect($('.pop[role="alertdialog"]')).toHaveText(expect.stringContaining("Home"));
    expect(await callsOf(del)).toEqual([]);
    expect(await projectNames()).toContain("Home");
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    expect(await waitForCalls(del)).toEqual([{ id: "p4" }]);
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch"]);
  });

  it("calls nothing and keeps the project when the question is cancelled", async () => {
    await openTodo();
    const del = await mock("todoist_delete_project", true);
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(5)`).click();
    await $('.pop[role="alertdialog"] .popup-actions .text-btn:not(.danger)').click();
    await expect($('.pop[role="alertdialog"]')).not.toExist();
    expect(await callsOf(del)).toEqual([]);
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch", "Home"]);
  });

  it("goes back to 今日 when the open project is deleted, with its sub-projects out of the list", async () => {
    await openTodo();
    const del = await mock("todoist_delete_project", true);
    await mock("todoist_load", holds);
    await projectOf("p1").click();
    await expect($("#todo-title")).toHaveText("Work");
    await rightClick(projectRow("p1"));
    await $(`${MENU} > button:nth-child(5)`).click();
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    expect(await waitForCalls(del)).toEqual([{ id: "p1" }]);
    await expect($("#todo-title")).toHaveText("今日");
    expect(await projectNames()).toEqual(["Home"]);
  });

  it("puts the project back and shows the error when archiving fails", async () => {
    await openTodo();
    const archive = await mock("todoist_archive_project", rejects("Todoist に接続できません"));
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(4)`).click();
    await waitForCalls(archive);
    await browser.waitUntil(async () => (await projectNames()).includes("Home"), { timeoutMsg: "Home did not come back" });
    await expect($(CARD)).toHaveText(expect.stringContaining("Todoist に接続できません"));
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch", "Home"]);
  });

  it("puts the project back, and the view with it left at 今日, and shows the error when deleting fails", async () => {
    await openTodo();
    const del = await mock("todoist_delete_project", rejects("Todoist に接続できません"));
    await rightClick(projectRow("p4"));
    await $(`${MENU} > button:nth-child(5)`).click();
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    await waitForCalls(del);
    await browser.waitUntil(async () => (await projectNames()).includes("Home"), { timeoutMsg: "Home did not come back" });
    await expect($(CARD)).toHaveText(expect.stringContaining("Todoist に接続できません"));
    expect(await projectNames()).toEqual(["Work", "Design", "Sketch", "Home"]);
  });

  const projectLines = () =>
    browser.execute(() =>
      [...document.querySelectorAll("#todo-projects .proj-line")].map((line) => [line.querySelector(".name")!.textContent, (line as HTMLElement).style.paddingLeft]),
    );
  const openMoveMenu = async (id: string) => {
    await rightClick(projectRow(id));
    await $(`${MENU} > button:nth-child(3)`).click();
    await expect($(MENU)).toBeDisplayed();
  };

  it("lists 一番上の階層 and the projects a project may be moved under, without itself, its sub-projects, its parent and the inbox", async () => {
    await openTodo();
    await openMoveMenu("p3");
    expect(await textsOf(`${MENU} > button`)).toEqual(["一番上の階層", "Work", "Home"]);
    await browser.keys("Escape");
    await expect($(MENU)).not.toExist();
    await openMoveMenu("p1");
    expect(await textsOf(`${MENU} > button`)).toEqual(["Home"]);
    await browser.keys("Escape");
    await openMoveMenu("p4");
    expect(await textsOf(`${MENU} > button`)).toEqual(["Work", "Design", "Sketch"]);
  });

  it("moves a project at once with todoist_move_project, the project id and the parent id, as the last sub-project of the parent", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await mock("todoist_load", holds);
    expect(await projectLines()).toEqual([["Work", "0px"], ["Design", "16px"], ["Sketch", "32px"], ["Home", "0px"]]);
    await openMoveMenu("p3");
    await $(`${MENU} > button:nth-child(3)`).click();
    expect(await waitForCalls(move)).toEqual([{ id: "p3", parentId: "p4" }]);
    expect(await projectLines()).toEqual([["Work", "0px"], ["Design", "16px"], ["Home", "0px"], ["Sketch", "16px"]]);
  });

  it("moves a project with its sub-projects, and their indent follows", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await mock("todoist_load", holds);
    await openMoveMenu("p4");
    await $(`${MENU} > button:nth-child(3)`).click();
    expect(await waitForCalls(move)).toEqual([{ id: "p4", parentId: "p3" }]);
    expect(await projectLines()).toEqual([["Work", "0px"], ["Design", "16px"], ["Sketch", "32px"], ["Home", "48px"]]);
    await rightClick(projectRow("p1"));
    await expect($(`${MENU} > button:nth-child(3)`)).toBeDisabled();
  });

  it("moves a project to the top level with parentId null, after the last project there, and its sub-projects with it", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await mock("todoist_load", holds);
    await openMoveMenu("p2");
    expect(await textsOf(`${MENU} > button`)).toEqual(["一番上の階層", "Home"]);
    await $(`${MENU} > button:nth-child(1)`).click();
    expect(await waitForCalls(move)).toEqual([{ id: "p2", parentId: null }]);
    expect(await projectLines()).toEqual([["Work", "0px"], ["Home", "0px"], ["Design", "0px"], ["Sketch", "16px"]]);
  });

  it("opens a closed parent so that the moved project shows", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await mock("todoist_load", holds);
    await toggleOf("p1").click();
    await browser.waitUntil(async () => (await projectLines()).length === 2);
    await openMoveMenu("p4");
    await $(`${MENU} > button:nth-child(1)`).click();
    await waitForCalls(move);
    expect((await projectLines()).map((l) => l[0])).toEqual(["Work", "Design", "Sketch", "Home"]);
  });

  it("opens every closed project above the new parent so that the moved project shows", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await mock("todoist_load", holds);
    await toggleOf("p2").click();
    await browser.waitUntil(async () => (await projectLines()).length === 3);
    await toggleOf("p1").click();
    await browser.waitUntil(async () => (await projectLines()).length === 2);
    await openMoveMenu("p4");
    await $(`${MENU} > button:nth-child(3)`).click();
    expect(await waitForCalls(move)).toEqual([{ id: "p4", parentId: "p3" }]);
    expect(await projectLines()).toEqual([["Work", "0px"], ["Design", "16px"], ["Sketch", "32px"], ["Home", "48px"]]);
  });

  it("puts the project back and shows the error when moving fails", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", rejects("Todoist に接続できません"));
    await openMoveMenu("p3");
    await $(`${MENU} > button:nth-child(1)`).click();
    await waitForCalls(move);
    await browser.waitUntil(async () => JSON.stringify(await projectLines()) === JSON.stringify([["Work", "0px"], ["Design", "16px"], ["Sketch", "32px"], ["Home", "0px"]]), { timeoutMsg: "the list did not come back" });
    await expect($(CARD)).toHaveText(expect.stringContaining("Todoist に接続できません"));
  });

  const heading = () => $("#todo-projects h3");
  async function dragProject(id: string, ...over: ChainablePromiseElement[]) {
    const drag = async () => {
      let action = browser.action("pointer").move({ origin: projectOf(id) }).down();
      for (const target of over) action = action.move({ origin: target });
      await action.up().perform();
    };
    try {
      await drag();
    } catch (error) {
      // The timed refresh can redraw the list after the row was found: start again on the new row.
      if (!String(error).includes("no longer attached")) throw error;
      await browser.execute(() => document.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 })));
      await drag();
    }
  }
  const ORIGINAL = [["Work", "0px"], ["Design", "16px"], ["Sketch", "32px"], ["Home", "0px"]];

  it("moves a project dropped on another project with todoist_move_project, marking that project on the way, and does not open the dropped project", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await mock("todoist_load", holds);
    await watchDrops();
    await dragProject("p3", projectOf("p4"));
    expect(await waitForCalls(move)).toEqual([{ id: "p3", parentId: "p4" }]);
    expect(await dropsSeen()).toEqual(["p4"]);
    expect(await projectLines()).toEqual([["Work", "0px"], ["Design", "16px"], ["Home", "0px"], ["Sketch", "16px"]]);
    await expect($(".dragging, .drop")).not.toExist();
    await expect($("#todo-title")).toHaveText("今日");
  });

  it("moves a project dropped on the heading プロジェクト to the end of the top level with parentId null, with its sub-projects", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await mock("todoist_load", holds);
    await watchDrops();
    await dragProject("p2", heading());
    expect(await waitForCalls(move)).toEqual([{ id: "p2", parentId: null }]);
    expect(await dropsSeen()).toEqual([""]);
    expect(await projectLines()).toEqual([["Work", "0px"], ["Home", "0px"], ["Design", "0px"], ["Sketch", "16px"]]);
    await expect($(".dragging, .drop")).not.toExist();
  });

  it("marks no row it cannot be dropped on: itself, its sub-projects, the inbox and 今日, and calls nothing when it is released there", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await watchDrops();
    await dragProject("p1", projectOf("p1"), projectOf("p2"), projectOf("p3"), heading(), projectOf("inbox"), projectOf("today"));
    expect(await dropsSeen()).toEqual([]);
    await dragProject("p3", projectOf("p3"), projectOf("p2"), projectOf("inbox"), projectOf("today"));
    expect(await dropsSeen()).toEqual([]);
    expect(await callsOf(move)).toEqual([]);
    expect(await projectLines()).toEqual(ORIGINAL);
    await expect($(".dragging, .drop")).not.toExist();
  });

  it("marks the heading only for a project that is not at the top level", async () => {
    await openTodo();
    await mock("todoist_move_project", true);
    await mock("todoist_load", holds);
    await watchDrops();
    await dragProject("p4", heading(), projectOf("p4"));
    expect(await dropsSeen()).toEqual([]);
    await dragProject("p3", heading());
    expect(await dropsSeen()).toEqual([""]);
  });

  it("opens the project on a press that does not move, and calls nothing", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", true);
    await press(projectOf("p4"));
    await expect($("#todo-title")).toHaveText("Home");
    expect(await callsOf(move)).toEqual([]);
  });

  it("puts the project back and shows the error when the dropped move fails", async () => {
    await openTodo();
    const move = await mock("todoist_move_project", rejects("Todoist に接続できません"));
    await dragProject("p3", projectOf("p4"));
    await waitForCalls(move);
    await browser.waitUntil(async () => JSON.stringify(await projectLines()) === JSON.stringify(ORIGINAL), { timeoutMsg: "the list did not come back" });
    await expect($(CARD)).toHaveText(expect.stringContaining("Todoist に接続できません"));
  });
});

describe("todo: make a project (T-8)", () => {
  const FIELD = "#todo-projects .proj-new-input";
  const ROW = "#todo-projects .proj-new";
  const SAVE = "#todo-projects .proj-new .proj-new-save";
  const plusOf = (id: string) => `#todo-projects .proj-line[data-project="${id}"] .proj-add`;
  const TOP = "#todo-projects .proj-add-top";
  // The button shows on the pointer or the focus only (the CSS), and the E2E window has neither, so the script presses it.
  const pressHidden = (selector: string) =>
    browser.execute(
      (s, once) => {
        if (!window.__e2e_once__(once)) return;
        (document.querySelector(s) as HTMLElement).click();
      },
      selector,
      onceId(),
    );
  const order = () =>
    browser.execute(() =>
      [...document.querySelector("#todo-projects")!.children].map((el) => (el.classList.contains("proj-new") ? "[new]" : el.classList.contains("proj-add-top") ? "[top]" : (el.querySelector(".name")?.textContent ?? el.textContent))),
    );
  const NAMES = ["インボックス", "今日", "完了済み", "プロジェクト", "Work", "Design", "Sketch", "Home"];
  const created = (parentId: string | null, depth: number) => ({ id: "p5", name: "Errands", color: "#808080", inbox: false, parentId, depth, url: "https://app.todoist.com/app/project/p5" });
  const withCreated = (parentId: string | null, depth: number) => {
    const data = todoData();
    const at = parentId === null ? data.projects.length : data.projects.findIndex((p) => p.id === parentId) + 1;
    data.projects.splice(at, 0, created(parentId, depth));
    return data;
  };
  const type = async (text: string) => {
    await $(FIELD).setValue(text);
  };

  it("puts a ＋ named サブプロジェクトを追加 on each project, none on インボックス and 今日, hidden until the pointer or the focus is on the row", async () => {
    await openTodo();
    expect(await count("#todo-projects .proj-add")).toBe(4);
    expect(await count("#todo-projects > .proj-add")).toBe(0);
    expect(await count('#todo-projects .proj-line:not([data-project]) .proj-add')).toBe(0);
    await expect($(plusOf("p4"))).toHaveAttribute("aria-label", "サブプロジェクトを追加");
    expect(await browser.execute((s) => getComputedStyle(document.querySelector(s)!).visibility, plusOf("p4"))).toBe("hidden");
    // :hover and :focus-within never match in the E2E window, so the rule that shows the button is read from the stylesheet.
    const shown = await browser.execute(() => {
      const found: string[] = [];
      for (const sheet of document.styleSheets)
        for (const rule of sheet.cssRules) if (rule instanceof CSSStyleRule && rule.selectorText.includes(".proj-add") && rule.style.visibility === "visible") found.push(rule.selectorText);
      return found.join(" | ");
    });
    expect(shown).toContain(":hover");
    expect(shown).toContain(":focus-within");
    await expect($(TOP)).toHaveText("プロジェクトを追加");
    expect(await order()).toEqual([...NAMES, "[top]"]);
  });

  it("hides the count of a project row while the pointer or the focus is on the row, so that it does not lie under the ＋", async () => {
    await openTodo();
    // :hover and :focus-within never match in the E2E window, so the rules are read from the stylesheet.
    const hiding = await browser.execute(() => {
      const found: string[] = [];
      for (const sheet of document.styleSheets)
        for (const rule of sheet.cssRules) if (rule instanceof CSSStyleRule && rule.selectorText.includes(".proj-line") && rule.selectorText.includes(".count") && rule.style.visibility === "hidden") found.push(rule.selectorText);
      return found.join(" | ");
    });
    expect(hiding).toContain(":hover");
    expect(hiding).toContain(":focus-within");
    expect(await browser.execute((s) => getComputedStyle(document.querySelector(s)!).visibility, "#todo-projects .proj-line[data-project] .proj .count")).toBe("visible");
  });

  it("opens the field after the last sub-project of the project that ＋ is pressed on, one level deeper, with no placeholder and with 追加 off while the name is empty or blank", async () => {
    await openTodo();
    await pressHidden(plusOf("p1"));
    await expect($(FIELD)).toBeDisplayed();
    expect(await order()).toEqual(["インボックス", "今日", "完了済み", "プロジェクト", "Work", "Design", "Sketch", "[new]", "Home", "[top]"]);
    expect(await browser.execute((s) => (document.querySelector(s) as HTMLElement).style.paddingLeft, ROW)).toBe("26px");
    await expect($(FIELD)).toHaveAttribute("aria-label", "プロジェクトの名前");
    await expect($(FIELD)).not.toHaveAttribute("placeholder");
    await expect($(SAVE)).toHaveAttribute("aria-label", "追加");
    await expect($(SAVE)).toBeDisabled();
    await type("   ");
    await expect($(SAVE)).toBeDisabled();
    await type("Errands");
    await expect($(SAVE)).toBeEnabled();
  });

  it("opens a closed parent first, so that the field shows under it", async () => {
    await openTodo();
    await $('#todo-projects .toggle[data-id="p1"]').click();
    await browser.waitUntil(async () => (await order()).join() === ["インボックス", "今日", "完了済み", "プロジェクト", "Work", "Home", "[top]"].join(), { timeoutMsg: "Work did not close" });
    await pressHidden(plusOf("p1"));
    await expect($(FIELD)).toBeDisplayed();
    expect(await order()).toEqual(["インボックス", "今日", "完了済み", "プロジェクト", "Work", "Design", "Sketch", "[new]", "Home", "[top]"]);
    await expect($('#todo-projects .toggle[data-id="p1"]')).toHaveAttribute("aria-expanded", "true");
  });

  it("opens the field at the end of the top level with the button プロジェクトを追加, at no indent, and keeps the button last", async () => {
    await openTodo();
    await $(TOP).click();
    await expect($(FIELD)).toBeDisplayed();
    expect(await order()).toEqual([...NAMES, "[new]", "[top]"]);
    expect(await browser.execute((s) => (document.querySelector(s) as HTMLElement).style.paddingLeft, ROW)).toBe("10px");
  });

  it("calls todoist_add_project with the trimmed name and parentId null on Enter, then reads the list again and opens the new project", async () => {
    await openTodo();
    const add = await mock("todoist_add_project", created(null, 0));
    await mock("todoist_load", withCreated(null, 0));
    await $(TOP).click();
    await type("  Errands  ");
    await browser.keys("Enter");
    expect(await waitForCalls(add)).toEqual([{ name: "Errands", parentId: null }]);
    await expect($("#todo-title")).toHaveText("Errands");
    await expect($(ROW)).not.toExist();
    expect(await order()).toEqual([...NAMES, "Errands", "[top]"]);
    await expect($('#todo-projects .proj[data-view="p5"]')).toHaveAttribute("aria-current", "true");
  });

  it("calls todoist_add_project with the parent's id when 追加 is pressed, and shows the new sub-project under its parent", async () => {
    await openTodo();
    const add = await mock("todoist_add_project", created("p4", 1));
    await mock("todoist_load", withCreated("p4", 1));
    await pressHidden(plusOf("p4"));
    await type("Errands");
    await $(SAVE).click();
    expect(await waitForCalls(add)).toEqual([{ name: "Errands", parentId: "p4" }]);
    await expect($("#todo-title")).toHaveText("Errands");
    expect(await order()).toEqual(["インボックス", "今日", "完了済み", "プロジェクト", "Work", "Design", "Sketch", "Home", "Errands", "[top]"]);
  });

  it("cancels with Escape and calls nothing", async () => {
    await openTodo();
    const add = await mock("todoist_add_project", created(null, 0));
    await pressHidden(plusOf("p1"));
    await type("Errands");
    await browser.keys("Escape");
    await expect($(ROW)).not.toExist();
    expect(await callsOf(add)).toEqual([]);
    expect(await order()).toEqual([...NAMES, "[top]"]);
  });

  it("cancels with a press outside the row and calls nothing", async () => {
    await openTodo();
    const add = await mock("todoist_add_project", created(null, 0));
    await $(TOP).click();
    await type("Errands");
    await press($("#todo-projects h3"));
    await expect($(ROW)).not.toExist();
    expect(await callsOf(add)).toEqual([]);
  });

  it("calls nothing on Enter with an empty or blank name", async () => {
    await openTodo();
    const add = await mock("todoist_add_project", created(null, 0));
    await $(TOP).click();
    await type("   ");
    await browser.keys("Enter");
    expect(await callsOf(add)).toEqual([]);
    await expect($(FIELD)).toBeDisplayed();
  });

  it("holds the field and 追加 while the call runs, and a press outside does not cancel it", async () => {
    await openTodo();
    const add = await mock("todoist_add_project", holds);
    await $(TOP).click();
    await type("Errands");
    await browser.keys("Enter");
    await waitForCalls(add);
    await expect($(FIELD)).toBeDisabled();
    await expect($(SAVE)).toBeDisabled();
    await press($("#todo-projects h3"));
    await expect($(ROW)).toBeDisplayed();
    await mock("todoist_load", withCreated(null, 0));
    await release("todoist_add_project", created(null, 0));
    await expect($("#todo-title")).toHaveText("Errands");
    await expect($(ROW)).not.toExist();
  });

  it("shows Todoist's error in a card and gives the field back with the text when the call fails", async () => {
    await openTodo();
    const add = await mock("todoist_add_project", rejects("Todoist に接続できません"));
    await $(TOP).click();
    await type("Errands");
    await browser.keys("Enter");
    await waitForCalls(add);
    await expect($(CARD)).toHaveText(expect.stringContaining("Todoist に接続できません"));
    await expect($(FIELD)).toBeEnabled();
    await expect($(FIELD)).toHaveValue("Errands");
    await expect($(SAVE)).toBeEnabled();
    await expect($("#todo-title")).toHaveText("今日");
    expect(await order()).toEqual([...NAMES, "[new]", "[top]"]);
  });

  it("closes the field and opens nothing when the answer is null (a token is needed)", async () => {
    await openTodo();
    const add = await mock("todoist_add_project", null);
    await $(TOP).click();
    await type("Errands");
    await browser.keys("Enter");
    await waitForCalls(add);
    await expect($(ROW)).not.toExist();
    await expect($("#todo-title")).toHaveText("今日");
  });
});
