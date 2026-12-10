import { boot, callsOf, CARD, CARDS, WARN_CARDS, count, holds, inbox, jiraBoard, jiraDetail, jiraIssue, jiraIssues, jiraIssueType, jiraProject, jiraSprint, logged, mock, mocks, onceId, rejects, release, textsOf, waitForCalls, waitForCard, waitForCount, waitForLog } from "../support";
import { orcaOverview, sample, worktrees } from "../orca-support";

describe("jira: the 2-pane screen and feat:jira group tab (J-1, J-2)", () => {
  const connected = { site: "https://example.atlassian.net", email: "me@example.com", hasToken: true, boardId: null };
  const here = { environment: null, project: "proj_example-app" };
  const api = { environment: null, project: "proj_example-api" };
  const board = jiraBoard(1, "Example board");
  const sprint12 = jiraSprint(12, "Sprint 12");
  const sprint13 = jiraSprint(13, "Sprint 13", "future");
  const issuesOf = {
    12: jiraIssues([jiraIssue("EX-1", "Write the page", "In Progress", "indeterminate"), jiraIssue("EX-2", "Fix the list", "In Review", "indeterminate"), jiraIssue("EX-3", "Plan the work", "To Do")]),
    13: jiraIssues([jiraIssue("EX-4", "Draft the next step", "To Do")]),
  };
  const backlog = jiraIssues([jiraIssue("EX-5", "Clean up the old code", "To Do"), jiraIssue("EX-6", "Remove the flag", "In Review", "indeterminate")]);
  const withDone = jiraIssues([jiraIssue("EX-1", "Write the page", "In Progress", "indeterminate"), jiraIssue("EX-2", "Fix the list", "Done", "done"), jiraIssue("EX-3", "Plan the work", "To Do")]);
  const OPEN = "::open::";
  const NONE = "::none::";
  const mia = { assignee: "Mia", assigneeAccountId: "acc-mia" };
  const ken = { assignee: "Ken", assigneeAccountId: "acc-ken" };
  const owned = jiraIssues([jiraIssue("EX-1", "Write the page", "In Progress", "indeterminate", mia), jiraIssue("EX-2", "Fix the list", "To Do", "new", ken), jiraIssue("EX-3", "Plan the work", "To Do"), jiraIssue("EX-7", "Review it", "In Review", "indeterminate", mia)]);
  const me = { accountId: "acc-mia", displayName: "Mia", emailAddress: null };
  const jiraFixtures = (extra: Record<string, unknown> = {}) => ({
    inbox: inbox(),
    orca_overview: orcaOverview(sample(), worktrees()),
    jira_settings: connected,
    jira_myself: { accountId: null, displayName: "", emailAddress: null },
    jira_boards: [board, jiraBoard(2, "Example kanban", "kanban")],
    jira_sprints: [sprint12, sprint13],
    jira_issues_of: issuesOf,
    jira_backlog: backlog,
    ...extra,
  });

  async function openJira(fixtures: Record<string, unknown> = jiraFixtures()) {
    await boot(fixtures);
    await $("#nav-jira").click();
    await expect($("#jira")).toBeDisplayed();
  }
  const selectProject = (key: string, environment: string | null = null) => pick("jira-project", JSON.stringify([environment, `proj_${key}`]));
  const tabOf = (id: string) => $(`#jira-tabs .jira-tab[data-jira-tab-id="${id}"]`);
  const sectionsOf = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#jira-list .orca-jira-section")].map((s) => [s.dataset.key, ...[...s.querySelectorAll<HTMLElement>(".orca-jira-issue")].map((i) => i.dataset.key)]),
    );
  const rowOf = (key: string) =>
    browser.execute(
      (k) => {
        const row = document.querySelector<HTMLElement>(`.orca-jira-issue[data-key="${k}"]`)!;
        const part = (name: string) => row.querySelector<HTMLElement>(`.orca-jira-${name}`)!;
        return { key: part("key").textContent, summary: part("summary").textContent, status: part("status").textContent, assignee: part("assignee").textContent, category: row.dataset.category, summaryLine: getComputedStyle(part("summary")).textDecorationLine, summaryColor: getComputedStyle(part("summary")).color };
      },
      key,
    );
  const select = (id: string) => $(`#${id}`);
  // The driver's choice of an option of a select sends no `change` in this WebView, so the option is chosen in the page.
  const pick = (id: string, value: string) =>
    browser.execute(
      (i, v) => {
        const field = document.getElementById(i) as HTMLSelectElement;
        field.value = v;
        field.dispatchEvent(new Event("change"));
      },
      id,
      value,
    );
  const optionsOf = (id: string) => browser.execute((i) => [...document.querySelectorAll<HTMLOptionElement>(`#${i} option`)].map((o) => [o.value, o.textContent]), id);

  it("opens feat:jira group tab and #jira 2-pane screen from #nav-jira, and reads nothing until shown (J-2)", async () => {
    await boot(jiraFixtures());
    await expect($("#jira")).not.toBeDisplayed();
    expect(await callsOf("jira_settings")).toEqual([]);
    await $("#nav-jira").click();
    await expect($('#orca-ptabs .orca-ptab[data-feature="jira"]')).toExist();
    await expect($("#jira")).toBeDisplayed();
    await expect($("#jira-side")).toBeDisplayed();
    await expect($("#jira-main")).toBeDisplayed();
    await expect($("#jira-project-env")).toHaveText("このマシン");
    expect(await waitForCalls("jira_settings")).toEqual([here]);
    await waitForCount("#jira-list .orca-jira-issue", 3);
  });

  const empty = { site: "", email: "", hasToken: false, boardId: null };
  const user = { displayName: "Example User", emailAddress: "me@example.com" };
  const field = (name: string) => $(`#jira-conn [aria-label="${name}"]`);
  const gear = () => $("#jira-config");
  const formButtons = () => browser.execute(() => [...document.querySelectorAll<HTMLButtonElement>("#jira-conn-buttons .text-btn")].filter((b) => !b.hidden).map((b) => b.textContent));
  const fillForm = async (site: string, email: string, token: string) => {
    await field("サイトの URL").setValue(site);
    await field("メールアドレス").setValue(email);
    await field("API トークン").setValue(token);
  };

  it("shows the form of the connection in place of the bar and the list while nothing is saved, and reads no board (J-1, #1395)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty }));
    await expect($("#jira-conn")).toBeDisplayed();
    await expect($("#jira-bar")).not.toBeDisplayed();
    await expect($("#jira-list")).not.toBeDisplayed();
    await expect(gear()).not.toBeDisplayed();
    await expect(field("サイトの URL")).toHaveValue("");
    await expect(field("メールアドレス")).toHaveValue("");
    await expect(field("API トークン")).toHaveAttribute("type", "password");
    expect(await formButtons()).toEqual(["保存", "接続を試す"]);
    expect(await count("#jira-conn-state:not([hidden])")).toBe(0);
    expect(await callsOf("jira_boards")).toEqual([]);
  });

  it("saves the connection of the project with 保存, empties the token, and reads the boards with it (J-1, #1395)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty }));
    const save = await mock("jira_save", connected);
    await fillForm("https://example.atlassian.net", "me@example.com", "tok-1");
    await $("#jira-save").click();
    expect(await waitForCalls(save)).toEqual([{ ...here, site: "https://example.atlassian.net", email: "me@example.com", token: "tok-1" }]);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await expect($("#jira-conn")).not.toBeDisplayed();
    await expect($("#jira-bar")).toBeDisplayed();
    await expect(gear()).toBeDisplayed();
    await expect(field("API トークン")).toHaveValue("");
    expect(await callsOf("jira_boards")).toEqual([here]);
    expect(await callsOf("jira_settings")).toHaveLength(1);
    expect(await count(CARDS)).toBe(0);
  });

  it("closes the form when the save succeeds, and shows the reading while the boards are on their way (J-1, #1395)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty }));
    await mock("jira_save", connected);
    const boards = await mock("jira_boards", holds);
    await fillForm("https://example.atlassian.net", "me@example.com", "tok-4");
    await $("#jira-save").click();
    expect(await waitForCalls(boards)).toEqual([here]);
    await expect($("#jira-conn")).not.toBeDisplayed();
    await expect($("#jira-list .pending")).toBeDisplayed();
    expect(await count("#jira-list .orca-jira-issue")).toBe(0);
    await release(boards, [board]);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await expect($("#jira-conn")).not.toBeDisplayed();
  });

  it("keeps the form as typed, with the reason in a card, when the save is refused (J-1, #1395)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty }));
    const reason = "サイトの URL は Atlassian Cloud のものだけです";
    const save = await mock("jira_save", rejects(reason));
    await fillForm("https://example.com", "me@example.com", "tok-2");
    await $("#jira-save").click();
    await waitForCalls(save);
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual([reason]);
    await expect($("#jira-conn")).toBeDisplayed();
    await expect(field("サイトの URL")).toHaveValue("https://example.com");
    await expect(field("API トークン")).toHaveValue("");
    await expect($("#jira-save")).toBeEnabled();
    expect(await callsOf("jira_boards")).toEqual([]);
  });

  it("tries the form's values with 接続を試す, keeps the buttons off while it waits, and says who it found, and saves nothing (J-1, #1395)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty }));
    const test = await mock("jira_test", holds);
    await mock("jira_save", connected);
    await fillForm("https://example.atlassian.net", "", "tok-3");
    await $("#jira-test").click();
    expect(await waitForCalls(test)).toEqual([{ ...here, site: "https://example.atlassian.net", email: "", token: "tok-3" }]);
    await expect($("#jira-test")).toBeDisabled();
    await expect($("#jira-save")).toBeDisabled();
    await release(test, user);
    await expect($("#jira-conn-status")).toHaveText("接続できました");
    await expect($("#jira-conn-status")).toHaveElementClass("ok");
    await expect($("#jira-conn-user")).toHaveText("Example User ・ me@example.com");
    await expect($("#jira-test")).toBeEnabled();
    await expect(field("API トークン")).toHaveValue("tok-3");
    expect(await callsOf("jira_save")).toEqual([]);
    expect(await callsOf("jira_boards")).toEqual([]);
  });

  it("says 接続できません with the reason in a card when the test fails (J-1, #1395)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty }));
    const reason = "Jira が認証を拒否しました（401）";
    const test = await mock("jira_test", rejects(reason));
    await fillForm("https://example.atlassian.net", "me@example.com", "tok-4");
    await $("#jira-test").click();
    await waitForCalls(test);
    await expect($("#jira-conn-status")).toHaveText("接続できません");
    await expect($("#jira-conn-status")).toHaveElementClass("warn");
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual([reason]);
    await expect($("#jira-test")).toBeEnabled();
    await expect(field("API トークン")).toHaveValue("tok-4");
  });

  it("opens the same form with the gear, with what is saved and no token, and closes it with 閉じる and no read (J-1, #1395)", async () => {
    await openJira(jiraFixtures());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await expect($("#jira-conn")).not.toBeDisplayed();
    await expect(gear()).toHaveAttribute("aria-label", "接続の設定");
    await expect(gear().$("svg")).toExist();
    await gear().click();
    await expect($("#jira-conn")).toBeDisplayed();
    await expect($("#jira-bar")).not.toBeDisplayed();
    await expect($("#jira-list")).not.toBeDisplayed();
    await expect(field("サイトの URL")).toHaveValue(connected.site);
    await expect(field("メールアドレス")).toHaveValue(connected.email);
    await expect(field("API トークン")).toHaveValue("");
    await expect($("#jira-conn-status")).toHaveText("保存済み");
    await expect($("#jira-conn-status")).toHaveElementClass("ok");
    expect(await formButtons()).toEqual(["保存", "接続を試す", "削除", "閉じる"]);
    await field("メールアドレス").setValue("typed@example.com");
    await $("#jira-close").click();
    await expect($("#jira-conn")).not.toBeDisplayed();
    await expect($("#jira-list")).toBeDisplayed();
    expect(await count("#jira-list .orca-jira-issue")).toBe(3);
    expect(await callsOf("jira_settings")).toHaveLength(1);
    expect(await callsOf("jira_boards")).toHaveLength(1);
    await gear().click();
    await expect(field("メールアドレス")).toHaveValue(connected.email);
  });

  it("changes the connection with 保存 from the gear (an empty token keeps the stored one) and reads everything with it (J-1, #1395)", async () => {
    await openJira(jiraFixtures());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const save = await mock("jira_save", { ...connected, email: "other@example.com" });
    await gear().click();
    await field("メールアドレス").setValue("other@example.com");
    await $("#jira-save").click();
    expect(await waitForCalls(save)).toEqual([{ ...here, site: connected.site, email: "other@example.com", token: "" }]);
    await waitForCalls("jira_boards", 2);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await expect($("#jira-conn")).not.toBeDisplayed();
    await expect($("#jira-bar")).toBeDisplayed();
  });

  it("deletes the connection of the project with 削除 and shows the empty form (J-1, #1395)", async () => {
    await openJira(jiraFixtures());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const del = await mock("jira_delete", null);
    await gear().click();
    await $("#jira-delete").click();
    expect(await waitForCalls(del)).toEqual([here]);
    await expect($("#jira-conn")).toBeDisplayed();
    await expect(field("サイトの URL")).toHaveValue("");
    await expect(field("メールアドレス")).toHaveValue("");
    expect(await formButtons()).toEqual(["保存", "接続を試す"]);
    await expect(gear()).not.toBeDisplayed();
    await expect($("#jira-list")).not.toBeDisplayed();
    expect(await count("#jira-list .orca-jira-issue")).toBe(0);
    expect(await callsOf("jira_boards")).toEqual([here]);
  });

  it("keeps the connection and the form with the reason in a card when the delete is refused (J-1, #1395)", async () => {
    await openJira(jiraFixtures());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const reason = "キーチェーンを読めません";
    await mock("jira_delete", rejects(reason));
    await gear().click();
    await $("#jira-delete").click();
    await waitForCalls("jira_delete");
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual([reason]);
    await expect($("#jira-conn")).toBeDisplayed();
    expect(await formButtons()).toEqual(["保存", "接続を試す", "削除", "閉じる"]);
    await expect($("#jira-delete")).toBeEnabled();
  });

  it("keeps a connection to each project: another project has its own empty form (J-1, #1395)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty }));
    await field("サイトの URL").setValue("https://typed.atlassian.net");
    await selectProject("example-api");
    await waitForCalls("jira_settings", 2);
    expect(await callsOf("jira_settings")).toEqual([here, api]);
    await expect($("#jira-conn")).toBeDisplayed();
    await expect(field("サイトの URL")).toHaveValue("");
  });

  const copyRows = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#jira-copy .orca-jira-copy-row")].map((r) => [".orca-jira-copy-name", ".orca-jira-copy-chip", ".orca-jira-copy-meta", ".text-btn"].map((s) => r.querySelector(s)!.textContent)),
    );
  const copyButtons = () => $$("#jira-copy .text-btn");
  const own = { environment: null, project: "proj_example-app", site: "https://example.atlassian.net", email: "me@example.com" };
  const web = { environment: null, project: "proj_example-web", site: "https://example.atlassian.net", email: "me@example.com" };
  const studio = { environment: "Studio", project: "proj_example-api", site: "https://client.atlassian.net", email: "" };
  const others = [own, web, studio];

  it("lists the connections of the other projects above the form, one row each with the name, the place, the site and the email address, and 使う (J-1, #1425)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty, jira_connections: others }));
    await waitForCount("#jira-copy .orca-jira-copy-row", 2);
    expect(await callsOf("jira_connections")).toContainEqual(null);
    expect(await copyRows()).toEqual([
      ["example-webこのマシン", "このマシン", "example.atlassian.net ・ me@example.com", "使う"],
      ["proj_example-apiStudio", "Studio", "client.atlassian.net", "使う"],
    ]);
    expect(await textsOf("#jira-copy .orca-jira-copy-sep")).toEqual(["新しく入力"]);
    await expect($("#jira-conn")).toBeDisplayed();
    expect(await browser.execute(() => !!(document.getElementById("jira-copy")!.compareDocumentPosition(document.getElementById("jira-conn")!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    expect(await count("#jira-copy [placeholder]")).toBe(0);
    expect(await callsOf("jira_boards")).toEqual([]);
  });

  it("draws no row and no separator when no other project has a connection, and never the project's own (J-1, #1425)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty, jira_connections: [own] }));
    await waitForCalls("jira_connections");
    await expect($("#jira-conn")).toBeDisplayed();
    await expect($("#jira-copy")).not.toBeDisplayed();
    expect(await count(".orca-jira-copy-row, .orca-jira-copy-sep")).toBe(0);
    await mock("jira_connections", []);
    await selectProject("example-api");
    await waitForCalls("jira_connections");
    expect(await callsOf("jira_settings")).toEqual([here, api]);
    await expect($("#jira-copy")).not.toBeDisplayed();
    expect(await count(".orca-jira-copy-row, .orca-jira-copy-sep")).toBe(0);
  });

  it("copies the connection of a row with 使う: the keys of both, the buttons off while it waits, then the form closes and the boards are read with no new read of the settings (J-1, #1425)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty, jira_connections: others }));
    await waitForCount("#jira-copy .orca-jira-copy-row", 2);
    const copy = await mock("jira_copy", holds);
    await copyButtons()[1].click();
    expect(await waitForCalls(copy)).toEqual([{ ...here, fromEnvironment: "Studio", fromProject: "proj_example-api" }]);
    await expect(copyButtons()[0]).toBeDisabled();
    await expect(copyButtons()[1]).toBeDisabled();
    await expect($("#jira-save")).toBeDisabled();
    expect(await callsOf("jira_boards")).toEqual([]);
    const boards = await mock("jira_boards", holds);
    await release(copy, connected);
    expect(await waitForCalls(boards)).toEqual([here]);
    await expect($("#jira-conn")).not.toBeDisplayed();
    await expect($("#jira-copy")).not.toBeDisplayed();
    await expect($("#jira-list .pending")).toBeDisplayed();
    expect(await count("#jira-list .orca-jira-issue")).toBe(0);
    await release(boards, [board]);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await expect($("#jira-conn")).not.toBeDisplayed();
    await expect($("#jira-copy")).not.toBeDisplayed();
    await expect($("#jira-bar")).toBeDisplayed();
    await expect(gear()).toBeDisplayed();
    expect(await callsOf("jira_boards")).toEqual([here]);
    expect(await callsOf("jira_settings")).toHaveLength(1);
    expect(await count(CARDS)).toBe(0);
  });

  it("keeps the 使う of the rows off while 保存 or 接続を試す waits (J-1, #1425)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty, jira_connections: others }));
    await waitForCount("#jira-copy .orca-jira-copy-row", 2);
    const test = await mock("jira_test", holds);
    await fillForm("https://example.atlassian.net", "me@example.com", "tok-5");
    await $("#jira-test").click();
    await waitForCalls(test);
    await expect(copyButtons()[0]).toBeDisabled();
    await expect(copyButtons()[1]).toBeDisabled();
    await release(test, user);
    await expect(copyButtons()[0]).toBeEnabled();
    await expect(copyButtons()[1]).toBeEnabled();
    const save = await mock("jira_save", holds);
    await $("#jira-save").click();
    await waitForCalls(save);
    await expect(copyButtons()[0]).toBeDisabled();
    await expect(copyButtons()[1]).toBeDisabled();
    await release(save, connected);
    await waitForCount("#jira-list .orca-jira-issue", 3);
  });

  it("keeps the rows and the form, with the reason in a card, when the copy is refused (J-1, #1425)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty, jira_connections: others }));
    await waitForCount("#jira-copy .orca-jira-copy-row", 2);
    const reason = "コピー元の API トークンが保存されていません";
    const copy = await mock("jira_copy", rejects(reason));
    await copyButtons()[0].click();
    expect(await waitForCalls(copy)).toEqual([{ ...here, fromEnvironment: null, fromProject: "proj_example-web" }]);
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual([reason]);
    expect(await count("#jira-copy .orca-jira-copy-row")).toBe(2);
    await expect(copyButtons()[0]).toBeEnabled();
    await expect(copyButtons()[1]).toBeEnabled();
    await expect($("#jira-save")).toBeEnabled();
    await expect($("#jira-conn")).toBeDisplayed();
    expect(await callsOf("jira_boards")).toEqual([]);
    expect(await callsOf("jira_settings")).toHaveLength(1);
  });

  it("leaves no row when the connections cannot be read, with the failure in the log and no card (J-1, #1425)", async () => {
    const reason = "キーチェーンを読めません";
    await openJira(jiraFixtures({ jira_settings: empty, jira_connections: rejects(reason) }));
    await waitForCalls("jira_connections");
    await waitForLog(reason);
    expect((await logged()).some((l) => l.level === "error" && l.source === "jira" && l.message.includes(reason))).toBe(true);
    await expect($("#jira-conn")).toBeDisplayed();
    await expect($("#jira-copy")).not.toBeDisplayed();
    expect(await count(".orca-jira-copy-row, .orca-jira-copy-sep")).toBe(0);
    expect(await count(CARDS)).toBe(0);
  });

  it("does not offer the connections in the form that the gear opens, and offers them again after 削除 (J-1, #1425)", async () => {
    await openJira(jiraFixtures({ jira_connections: others }));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const conns = await mock("jira_connections", others);
    await gear().click();
    await expect($("#jira-conn")).toBeDisplayed();
    await expect($("#jira-copy")).not.toBeDisplayed();
    expect(await count(".orca-jira-copy-row")).toBe(0);
    expect(await callsOf(conns)).toEqual([]);
    await mock("jira_delete", null);
    await $("#jira-delete").click();
    await waitForCount("#jira-copy .orca-jira-copy-row", 2);
    expect(await callsOf(conns)).toEqual([null]);
    await expect($("#jira-conn")).toBeDisplayed();
  });

  it("saves the board that is chosen for the project, and shows the saved board the next time (J-1, J-2, #1395)", async () => {
    const two = { jira_boards: [board, jiraBoard(2, "Second board")], jira_sprints: [sprint12] };
    await openJira(jiraFixtures(two));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const set = await mock("jira_set_board", { ...connected, boardId: 2 });
    await mock("jira_sprints", [sprint13]);
    await pick("jira-board", "2");
    expect(await waitForCalls(set)).toEqual([{ ...here, boardId: 2 }]);
    await expect(gear()).toBeDisplayed();
    await mock("jira_settings", { ...connected, boardId: 2 });
    await mock("jira_sprints", [sprint13]);
    await $("#jira-reload").click();
    expect(await waitForCalls("jira_sprints")).toEqual([{ ...here, boardId: 2 }]);
    await expect(select("jira-board")).toHaveValue("2");
  });

  it("starts with the board that the project saved, and with the first one when the saved one is gone (J-1, J-2, #1395)", async () => {
    const two = { jira_boards: [board, jiraBoard(2, "Second board")], jira_sprints: [sprint12] };
    await openJira(jiraFixtures({ ...two, jira_settings: { ...connected, boardId: 2 } }));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await callsOf("jira_sprints")).toEqual([{ ...here, boardId: 2 }]);
    await expect(select("jira-board")).toHaveValue("2");
    expect(await callsOf("jira_set_board")).toEqual([]);
    await mock("jira_settings", { ...connected, boardId: 99 });
    await selectProject("example-api");
    await waitForCalls("jira_sprints", 2);
    expect(await callsOf("jira_sprints")).toEqual([{ ...here, boardId: 2 }, { ...api, boardId: 1 }]);
  });

  it("shows the scrum boards and the team-managed boards, and no kanban board (J-2, #1395)", async () => {
    await openJira(jiraFixtures({ jira_boards: [board, jiraBoard(3, "Team board", "simple"), jiraBoard(2, "Example kanban", "kanban")] }));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await optionsOf("jira-board")).toEqual([["1", "Example board"], ["3", "Team board"]]);
  });

  it("says Jira's refusal of the sprints of a team-managed board that has none on a card, and still reads its backlog (J-2, #1395)", async () => {
    await openJira(jiraFixtures({ jira_boards: [jiraBoard(3, "Team board", "simple")] }));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const refusal = "Jira が 400 を返しました: The board does not support sprints";
    await mocks({
      jira_sprints: rejects(refusal),
      jira_backlog: backlog,
      jira_sprint_issues: issuesOf[12],
      jira_settings: { ...connected, boardId: 3 },
    });
    await $("#jira-reload").click();
    await waitForCard(refusal);
    expect(await count(CARDS)).toBe(1);
    expect(await count("#jira-list .orca-file-note")).toBe(0);
    expect(await callsOf("jira_sprints")).toEqual([{ ...here, boardId: 3 }]);
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await sectionsOf()).toEqual([["backlog", "EX-5", "EX-6"]]);
    expect(await callsOf("jira_backlog")).toEqual([{ ...here, boardId: 3 }]);
    expect(await callsOf("jira_sprint_issues")).toEqual([]);
    await expect(select("jira-sprint")).not.toBeDisplayed();
    await expect(plus()).toBeDisplayed();
    expect(await count(CARDS)).toBe(1);
    await mock("jira_boards", [board]);
    await mock("jira_settings", { ...connected, boardId: 1 });
    await $("#jira-reload").click();
    await waitForCount(`${CARDS} .error-card-action`, 1);
    expect(await count(CARDS)).toBe(1);
    expect(await count("#jira-list .orca-jira-issue")).toBe(0);
  });

  it("reads the scrum boards, the sprints and the tickets of the first sprint only, and draws a row of two lines for each ticket (J-2, #1407)", async () => {
    await openJira(jiraFixtures());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await callsOf("jira_boards")).toEqual([here]);
    expect(await callsOf("jira_sprints")).toEqual([{ ...here, boardId: 1 }]);
    expect(await callsOf("jira_sprint_issues")).toEqual([{ ...here, sprintId: 12 }]);
    expect(await callsOf("jira_backlog")).toEqual([]);
    expect(await sectionsOf()).toEqual([["s12", "EX-1", "EX-2", "EX-3"]]);
    expect(await textsOf(".orca-jira-head")).toEqual(["Sprint 12進行中3 件"]);
    await expect(select("jira-board")).not.toBeDisplayed();
    await expect(select("jira-sprint")).toBeDisplayed();
    expect(await rowOf("EX-1")).toMatchObject({ key: "EX-1", summary: "Write the page", status: "In Progress", assignee: "未割り当て", category: "indeterminate", summaryLine: "none" });
    expect(await count("#jira-list [placeholder]")).toBe(0);
  });

  it("draws a row in two lines: the summary, and under it the key, the status and the assignee (未割り当て when none), with no priority and a line between the rows (J-2, #1407, #1543)", async () => {
    const tickets = jiraIssues([jiraIssue("EX-1", "A long summary ".repeat(20), "To Do", "new", { assignee: "Mia" }), jiraIssue("EX-2", "No one has it", "To Do")]);
    await openJira(jiraFixtures({ jira_issues_of: { 12: tickets } }));
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await rowOf("EX-1")).toMatchObject({ assignee: "Mia" });
    expect(await rowOf("EX-2")).toMatchObject({ assignee: "未割り当て" });
    expect(await count(".orca-jira-priority")).toBe(0);
    const layout = await browser.execute(() => {
      const row = (k: string) => document.querySelector<HTMLElement>(`.orca-jira-issue[data-key="${k}"]`)!;
      const box = (k: string, part: string) => row(k).querySelector<HTMLElement>(`.orca-jira-${part}`)!.getBoundingClientRect();
      const line = (k: string) => getComputedStyle(row(k)).borderTopWidth;
      return { longHeight: box("EX-1", "summary").height, shortHeight: box("EX-2", "summary").height, metaBelow: box("EX-1", "meta").top >= box("EX-1", "summary").bottom, order: [...row("EX-1").querySelectorAll(".orca-jira-meta > *")].map((n) => n.className), lines: [line("EX-1"), line("EX-2")] };
    });
    expect(layout.longHeight).toBeLessThanOrEqual(layout.shortHeight * 2 + 1);
    expect(layout.longHeight).toBeGreaterThan(layout.shortHeight);
    expect(layout.metaBelow).toBe(true);
    expect(layout.order).toEqual(["orca-jira-key", "orca-jira-status", "orca-jira-assignee"]);
    expect(layout.lines).toEqual(["1px", "1px"]);
  });

  it("puts the sprint and the buttons in the first line of the bar and the status in a second line (J-2, #1543)", async () => {
    await openJira(jiraFixtures());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const tops = await browser.execute(() => {
      const box = (id: string) => {
        const r = document.getElementById(id)!.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height };
      };
      return { sprint: box("jira-sprint"), buttons: ["jira-new", "jira-reload", "jira-config"].map((id) => box(id)), status: box("jira-status") };
    });
    for (const button of tops.buttons) expect(Math.abs(button.top + button.height / 2 - (tops.sprint.top + tops.sprint.height / 2))).toBeLessThan(4);
    expect(tops.status.top).toBeGreaterThanOrEqual(tops.sprint.bottom);
  });

  it("shows no ticket that is done at first: the status select starts with 未完了, and the count follows (J-2, #1543)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: withDone } }));
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await sectionsOf()).toEqual([["s12", "EX-1", "EX-3"]]);
    expect(await textsOf(".orca-jira-count")).toEqual(["2 件"]);
    expect(await optionsOf("jira-status")).toEqual([["", "すべてのステータス"], [OPEN, "未完了"], ["In Progress", "In Progress"], ["Done", "Done"], ["To Do", "To Do"]]);
    expect(await browser.execute(() => (document.getElementById("jira-status") as HTMLSelectElement).selectedOptions[0].textContent)).toBe("未完了");
    await pick("jira-status", "");
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await sectionsOf()).toEqual([["s12", "EX-1", "EX-2", "EX-3"]]);
    expect(await textsOf(".orca-jira-count")).toEqual(["3 件"]);
  });

  it("keeps the status that was chosen when everything is read again, and starts with 未完了 again for another project (J-2, #1543)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: withDone } }));
    await waitForCount("#jira-list .orca-jira-issue", 2);
    await pick("jira-status", "");
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await $("#jira-reload").click();
    await waitForCalls("jira_sprint_issues", 2);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await browser.execute(() => (document.getElementById("jira-status") as HTMLSelectElement).value)).toBe("");
    await selectProject("example-api");
    await waitForCalls("jira_sprint_issues", 3);
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await sectionsOf()).toEqual([["s12", "EX-1", "EX-3"]]);
    expect(await browser.execute(() => (document.getElementById("jira-status") as HTMLSelectElement).selectedOptions[0].textContent)).toBe("未完了");
  });

  it("mutes the summary of a ticket that is done without striking it through, and colors the status by its category (J-2, #1407)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: withDone } }));
    await waitForCount("#jira-list .orca-jira-issue", 2);
    await pick("jira-status", "");
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const done = await rowOf("EX-2");
    expect([done.category, done.summaryLine]).toEqual(["done", "none"]);
    expect(done.summaryColor).not.toBe((await rowOf("EX-3")).summaryColor);
    expect((await rowOf("EX-3")).summaryLine).toBe("none");
    expect(await browser.execute(() => getComputedStyle(document.querySelector('.orca-jira-issue[data-key="EX-2"] .orca-jira-key')!).textDecorationLine)).toBe("none");
    const fills = await browser.execute(() => ["EX-3", "EX-1", "EX-2"].map((k) => getComputedStyle(document.querySelector(`.orca-jira-issue[data-key="${k}"] .orca-jira-status`)!).backgroundColor));
    expect(new Set(fills).size).toBe(3);
  });

  it("offers every sprint and the backlog last, and reads the tickets of what the choice names, once; every sprint leaves the backlog out (J-2, #1407)", async () => {
    await openJira(jiraFixtures());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await optionsOf("jira-sprint")).toEqual([["all", "すべてのスプリント"], ["12", "Sprint 12"], ["13", "Sprint 13"], ["backlog", "バックログ"]]);
    await pick("jira-sprint", "all");
    await waitForCount("#jira-list .orca-jira-section", 2);
    await waitForCount("#jira-list .orca-jira-issue", 4);
    expect(await sectionsOf()).toEqual([["s12", "EX-1", "EX-2", "EX-3"], ["s13", "EX-4"]]);
    expect(await textsOf(".orca-jira-state")).toEqual(["進行中", "予定"]);
    expect(await callsOf("jira_backlog")).toEqual([]);
    await pick("jira-sprint", "13");
    await waitForCount("#jira-list .orca-jira-section", 1);
    expect(await sectionsOf()).toEqual([["s13", "EX-4"]]);
    await pick("jira-sprint", "backlog");
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await sectionsOf()).toEqual([["backlog", "EX-5", "EX-6"]]);
    expect(await textsOf(".orca-jira-head")).toEqual(["バックログ2 件"]);
    expect(await callsOf("jira_sprint_issues")).toEqual([{ ...here, sprintId: 12 }, { ...here, sprintId: 13 }]);
    expect(await callsOf("jira_backlog")).toEqual([{ ...here, boardId: 1 }]);
    await pick("jira-sprint", "12");
    await pick("jira-sprint", "backlog");
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await callsOf("jira_backlog")).toHaveLength(1);
    expect(await callsOf("jira_sprint_issues")).toHaveLength(2);
  });

  it("narrows every section to the status that is chosen, and counts what is left (J-2, #1543)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: withDone, 13: issuesOf[13] } }));
    await waitForCount("#jira-list .orca-jira-issue", 2);
    await pick("jira-sprint", "all");
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await optionsOf("jira-status")).toEqual([["", "すべてのステータス"], [OPEN, "未完了"], ["In Progress", "In Progress"], ["Done", "Done"], ["To Do", "To Do"]]);
    expect(await sectionsOf()).toEqual([["s12", "EX-1", "EX-3"], ["s13", "EX-4"]]);
    await pick("jira-status", "Done");
    await waitForCount("#jira-list .orca-jira-issue", 1);
    expect(await sectionsOf()).toEqual([["s12", "EX-2"], ["s13"]]);
    expect(await textsOf(".orca-jira-count")).toEqual(["1 件", "0 件"]);
    await pick("jira-status", "To Do");
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await sectionsOf()).toEqual([["s12", "EX-3"], ["s13", "EX-4"]]);
    await pick("jira-status", "");
    await waitForCount("#jira-list .orca-jira-issue", 4);
    await pick("jira-status", OPEN);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await textsOf(".orca-jira-count")).toEqual(["2 件", "1 件"]);
    expect(await callsOf("jira_sprint_issues")).toHaveLength(2);
  });

  it("puts the status and the assignee side by side in the second line of the bar (J-2, #1544)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: owned } }));
    await waitForCount("#jira-list .orca-jira-issue", 4);
    await expect(select("jira-assignee")).toHaveAttribute("aria-label", "担当者");
    const boxes = await browser.execute(() => {
      const box = (id: string) => {
        const r = document.getElementById(id)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      return { sprint: box("jira-sprint"), status: box("jira-status"), assignee: box("jira-assignee") };
    });
    expect(boxes.assignee.top).toBeGreaterThanOrEqual(boxes.sprint.bottom);
    expect(Math.abs(boxes.assignee.top - boxes.status.top)).toBeLessThan(2);
    expect(boxes.assignee.left).toBeGreaterThanOrEqual(boxes.status.right);
  });

  it("starts with the credential's user as the assignee, asks for them once, and counts what is left (J-2, #1544)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: owned }, jira_myself: me }));
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await callsOf("jira_myself")).toEqual([here]);
    expect(await sectionsOf()).toEqual([["s12", "EX-1", "EX-7"]]);
    expect(await textsOf(".orca-jira-count")).toEqual(["2 件"]);
    expect(await optionsOf("jira-assignee")).toEqual([["", "すべての担当者"], ["acc-mia", "Mia"], ["acc-ken", "Ken"], [NONE, "未割り当て"]]);
    expect(await browser.execute(() => (document.getElementById("jira-assignee") as HTMLSelectElement).value)).toBe("acc-mia");
    expect(await count(CARDS)).toBe(0);
  });

  it("starts with every assignee when the first section has no ticket of the user, or when the user is not known (J-2, #1544)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: owned }, jira_myself: { accountId: "acc-zed", displayName: "Zed", emailAddress: null } }));
    await waitForCount("#jira-list .orca-jira-issue", 4);
    expect(await browser.execute(() => (document.getElementById("jira-assignee") as HTMLSelectElement).value)).toBe("");
    expect(await optionsOf("jira-assignee")).toEqual([["", "すべての担当者"], ["acc-mia", "Mia"], ["acc-ken", "Ken"], [NONE, "未割り当て"]]);
    expect(await textsOf(".orca-jira-count")).toEqual(["4 件"]);
    await mock("jira_myself", { accountId: null, displayName: "", emailAddress: null });
    await selectProject("example-api");
    await waitForCalls("jira_myself");
    await waitForCount("#jira-list .orca-jira-issue", 4);
    expect(await browser.execute(() => (document.getElementById("jira-assignee") as HTMLSelectElement).value)).toBe("");
    expect((await logged()).filter((l) => l.source === "jira")).toEqual([]);
  });

  it("starts with every assignee, one line of the log and no card, when jira_myself fails (J-2, #1544)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: owned }, jira_myself: rejects("Jira が認証を拒否しました（403）") }));
    await waitForCount("#jira-list .orca-jira-issue", 4);
    expect(await browser.execute(() => (document.getElementById("jira-assignee") as HTMLSelectElement).value)).toBe("");
    expect(await count(CARDS)).toBe(0);
    await waitForLog("Jira が認証を拒否しました（403）");
    expect((await logged()).filter((l) => l.level === "error" && l.source === "jira")).toHaveLength(1);
  });

  it("narrows every section to a person, to the tickets with no one, or to everyone, and counts what is left (J-2, #1544)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: owned, 13: issuesOf[13] }, jira_myself: me }));
    await waitForCount("#jira-list .orca-jira-issue", 2);
    await pick("jira-sprint", "all");
    await waitForCalls("jira_sprint_issues", 2);
    await pick("jira-assignee", "acc-ken");
    await waitForCount("#jira-list .orca-jira-issue", 1);
    expect(await sectionsOf()).toEqual([["s12", "EX-2"], ["s13"]]);
    expect(await textsOf(".orca-jira-count")).toEqual(["1 件", "0 件"]);
    await pick("jira-assignee", NONE);
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await sectionsOf()).toEqual([["s12", "EX-3"], ["s13", "EX-4"]]);
    await pick("jira-assignee", "");
    await waitForCount("#jira-list .orca-jira-issue", 5);
    expect(await textsOf(".orca-jira-count")).toEqual(["4 件", "1 件"]);
    await pick("jira-assignee", "acc-mia");
    await pick("jira-status", "In Review");
    await waitForCount("#jira-list .orca-jira-issue", 1);
    expect(await sectionsOf()).toEqual([["s12", "EX-7"], ["s13"]]);
    expect(await textsOf(".orca-jira-count")).toEqual(["1 件", "0 件"]);
    expect(await callsOf("jira_myself")).toHaveLength(1);
  });

  it("keeps the assignee that was chosen when everything is read again, and starts again for another project (J-2, #1544)", async () => {
    await openJira(jiraFixtures({ jira_issues_of: { 12: owned }, jira_myself: me }));
    await waitForCount("#jira-list .orca-jira-issue", 2);
    await pick("jira-assignee", "");
    await waitForCount("#jira-list .orca-jira-issue", 4);
    await $("#jira-reload").click();
    await waitForCalls("jira_sprint_issues", 2);
    await waitForCount("#jira-list .orca-jira-issue", 4);
    expect(await browser.execute(() => (document.getElementById("jira-assignee") as HTMLSelectElement).value)).toBe("");
    expect(await callsOf("jira_myself")).toHaveLength(1);
    await selectProject("example-api");
    await waitForCalls("jira_myself", 2);
    expect(await callsOf("jira_myself")).toEqual([here, api]);
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await browser.execute(() => (document.getElementById("jira-assignee") as HTMLSelectElement).value)).toBe("acc-mia");
  });

  it("reads the sprints and the backlog of another scrum board when it is chosen (J-2)", async () => {
    await openJira(jiraFixtures({ jira_boards: [board, jiraBoard(2, "Second board")], jira_sprints: [sprint12] }));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await expect(select("jira-board")).toBeDisplayed();
    expect(await optionsOf("jira-board")).toEqual([["1", "Example board"], ["2", "Second board"]]);
    await mock("jira_sprints", [sprint13]);
    await mock("jira_backlog", jiraIssues([jiraIssue("OTH-1", "Other ticket", "To Do")]));
    await pick("jira-board", "2");
    expect(await waitForCalls("jira_sprints")).toEqual([{ ...here, boardId: 2 }]);
    await waitForCount("#jira-list .orca-jira-issue", 1);
    expect(await sectionsOf()).toEqual([["s13", "EX-4"]]);
    expect(await callsOf("jira_backlog")).toEqual([]);
    await pick("jira-sprint", "backlog");
    await waitForCount("#jira-list .orca-jira-issue", 1);
    expect(await sectionsOf()).toEqual([["backlog", "OTH-1"]]);
    expect(await callsOf("jira_backlog")).toEqual([{ ...here, boardId: 2 }]);
  });

  it("says that a board has no scrum board when the boards are all of another kind (J-2)", async () => {
    await openJira(jiraFixtures({ jira_boards: [jiraBoard(2, "Example kanban", "kanban")] }));
    await waitForCount("#jira-list .orca-jira-none", 1);
    expect(await textsOf("#jira-list .orca-jira-none")).toEqual(["スクラムボードがありません"]);
    expect(await callsOf("jira_sprints")).toEqual([]);
  });

  it("keeps a section that failed with a card of its message and a button that reads it again (J-2)", async () => {
    await openJira(jiraFixtures({ jira_backlog: rejects("Jira が認証を拒否しました（401）") }));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await pick("jira-sprint", "backlog");
    await waitForCard("Jira が認証を拒否しました（401）");
    expect(await count(CARDS)).toBe(1);
    expect(await sectionsOf()).toEqual([["backlog"]]);
    expect(await count("#jira-list .pending")).toBe(0);
    expect(await textsOf(`${CARDS} .error-card-action`)).toEqual(["再読み込み"]);
    expect((await logged()).filter((l) => l.level === "error" && l.source === "jira" && l.message.includes("401"))).toHaveLength(1);
    await mock("jira_backlog", backlog);
    await $(`${CARDS} .error-card-action`).click();
    expect(await waitForCalls("jira_backlog")).toEqual([{ ...here, boardId: 1 }]);
    await waitForCount("#jira-list .orca-jira-issue", 2);
    await waitForCount(CARDS, 0);
    expect(await callsOf("jira_sprint_issues")).toHaveLength(1);
  });

  it("shows a failed read of the boards as a card with its message, writes it to the log once, and reads again with the button (J-2)", async () => {
    await openJira(jiraFixtures({ jira_boards: rejects("Jira が 500 を返しました: boom") }));
    await waitForCard("Jira が 500 を返しました: boom");
    await waitForLog("Jira が 500 を返しました: boom");
    expect((await logged()).filter((l) => l.message === "Jira が 500 を返しました: boom")).toHaveLength(1);
    expect(await count(CARDS)).toBe(1);
    expect(await count("#jira-list .orca-jira-issue")).toBe(0);
    expect(await textsOf(`${CARDS} .error-card-action`)).toEqual(["再読み込み"]);
    await mocks({ jira_boards: [board], jira_sprints: [sprint12], jira_sprint_issues: issuesOf[12], jira_backlog: backlog });
    await $(`${CARDS} .error-card-action`).click();
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await waitForCount(CARDS, 0);
  });

  it("says how many tickets were read when Jira has more, and reads everything again with the reload button (J-2)", async () => {
    await openJira(jiraFixtures({ jira_backlog: jiraIssues([jiraIssue("EX-5", "Clean up the old code", "To Do")], true) }));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await pick("jira-sprint", "backlog");
    await waitForCount("#jira-list .orca-jira-issue", 1);
    expect(await textsOf("#jira-list .orca-file-note")).toEqual(["1 件で打ち切りました"]);
    await mock("jira_backlog", backlog);
    await $("#jira-reload").click();
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await count("#jira-list .orca-file-note")).toBe(0);
    expect(await callsOf("jira_settings")).toHaveLength(2);
  });

  it("reads the connection of the project that the selector shows, and reads everything again for another project (J-2, #1394)", async () => {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await callsOf("jira_settings")).toEqual([here]);
    await selectProject("example-api");
    await waitForCalls("jira_settings", 2);
    expect(await callsOf("jira_settings")).toEqual([here, api]);
    await waitForCalls("jira_boards", 2);
    expect(await callsOf("jira_boards")).toEqual([here, api]);
    await waitForCalls("jira_sprints", 2);
    expect(await callsOf("jira_sprints")).toEqual([{ ...here, boardId: 1 }, { ...api, boardId: 1 }]);
    await waitForCalls("jira_sprint_issues", 2);
    expect(await callsOf("jira_sprint_issues")).toEqual([{ ...here, sprintId: 12 }, { ...api, sprintId: 12 }]);
    expect(await callsOf("jira_backlog")).toEqual([]);
  });

  it("opens a ticket in a tab that reads and writes through the connection of the project it was opened in (J-2, #1394)", async () => {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await openTicket("EX-1");
    expect(await waitForCalls("jira_issue")).toEqual([{ ...here, key: "EX-1" }]);
    await selectProject("example-api");
    await waitForCalls("jira_settings", 2);
    await waitForCalls("jira_sprint_issues", 2);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await openTicket("EX-1");
    await waitForCalls("jira_issue", 2);
    expect(await callsOf("jira_issue")).toEqual([{ ...here, key: "EX-1" }, { ...api, key: "EX-1" }]);
    await mock("jira_transitions", transitions);
    await editButton(FIELD.status).click();
    expect(await waitForCalls("jira_transitions")).toEqual([{ ...api, key: "EX-1" }]);
  });

  it("reads again each time the Jira screen is shown, and not at an interval (J-2)", async () => {
    await openJira(jiraFixtures());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await $("#nav-mail").click();
    await expect($("#jira")).not.toBeDisplayed();
    await $("#nav-jira").click();
    await waitForCalls("jira_boards", 2);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await browser.pause(1500);
    expect(await callsOf("jira_boards")).toHaveLength(2);
    expect(await callsOf("jira_sprint_issues")).toHaveLength(2);
  });

  const detailOf = {
    "EX-1": jiraDetail("EX-1", {
      summary: "Write the page",
      description: "Show **the ticket**.\n\n- one\n- two\n\n[spec](https://example.com/spec) and [bad](javascript:alert(1))\n\n<form><input name=\"x\"></form>",
      status: "In Progress",
      statusCategory: "indeterminate",
      assignee: "Mia",
      priority: "High",
      sprint: "Sprint 12",
      labels: ["ui", "ready"],
      parent: { key: "EX-100", summary: "The epic" },
      comments: [
        { author: "Ann", created: "2026-11-20 09:30", body: "Looks **good**" },
        { author: "Bob", created: "2026-11-21 18:05", body: "" },
      ],
    }),
    "EX-2": jiraDetail("EX-2", { summary: "Fix the list", status: "Done", statusCategory: "done" }),
  };
  const withTickets = () => jiraFixtures({ jira_details: detailOf });
  const openTicket = (key: string) =>
    browser.execute(
      (k, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(`.orca-jira-issue[data-key="${k}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      },
      key,
      onceId(),
    );

  it("opens the ticket in a tab of the right pane by one press on its row, and reads it (J-2, #1407)", async () => {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    expect(await callsOf("jira_issue")).toEqual([]);
    expect(await count(".orca-jira-tab")).toBe(0);
    await $('.orca-jira-issue[data-key="EX-1"]').click();
    await expect(tabOf("jira:1")).toBeDisplayed();
    await expect(tabOf("jira:1").$(".jira-tab-btn")).toHaveAttribute("aria-selected", "true");
    await expect(tabOf("jira:1").$(".jira-tab-title")).toHaveText("EX-1");
    await expect(tabOf("jira:1").$(".jira-tab-ic svg")).toExist();
    expect(await waitForCalls("jira_issue")).toEqual([{ ...here, key: "EX-1" }]);
    await expect($(".orca-jira-tab .orca-jira-title")).toHaveText("Write the page");
    await expect($("#jira-side")).toBeDisplayed();
  });

  it("draws the key with its parent, the summary, the description as Markdown and the comments, and the fields in the right column (J-2)", async () => {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await openTicket("EX-1");
    await expect($(".orca-jira-tab .orca-jira-title")).toBeDisplayed();
    expect(await textsOf(".orca-jira-tab-head .orca-edit-path")).toEqual(["EX-1"]);
    expect(await textsOf(".orca-jira-crumb")).toEqual(["EX-100/EX-1"]);
    const html = await browser.execute(() => document.querySelector(".orca-jira-main .orca-jira-desc > .md")!.innerHTML);
    expect(html).toContain("<strong>the ticket</strong>");
    expect(html).toContain("<li>one</li>");
    expect(html).toContain('href="https://example.com/spec"');
    expect(html).not.toContain("javascript:");
    expect(await count(".orca-jira-main .orca-jira-desc > .md form, .orca-jira-main .orca-jira-desc > .md input")).toBe(0);
    expect(await textsOf(".orca-jira-comments-head")).toEqual(["コメント 2 件"]);
    expect(await textsOf(".orca-jira-comment")).toEqual(["Ann2026-11-20 09:30Looks good", "Bob2026-11-21 18:05"]);
    expect(await textsOf(".orca-jira-side-row")).toEqual(["ステータスIn Progress", "担当Mia", "スプリントSprint 12", "優先度High", "ラベルuiready", "親EX-100The epic"]);
    await expect($(".orca-jira-pill")).toHaveAttribute("data-category", "indeterminate");
    expect(await count(".orca-jira-tab [placeholder]")).toBe(0);
  });

  it("says that a field has nothing when the ticket has none, and has no parent in its key line (J-2)", async () => {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await openTicket("EX-2");
    await expect($(".orca-jira-tab .orca-jira-title")).toHaveText("Fix the list");
    expect(await textsOf(".orca-jira-crumb")).toEqual(["EX-2"]);
    expect(await textsOf(".orca-jira-side-row")).toEqual(["ステータスDone", "担当未割り当て", "スプリントなし", "優先度なし", "ラベルなし", "親なし"]);
    expect(await textsOf(".orca-jira-comments-head")).toEqual(["コメント 0 件"]);
    expect(await count(".orca-jira-main .orca-jira-desc > .md")).toBe(0);
    await expect($(".orca-jira-pill")).toHaveAttribute("data-category", "done");
  });

  it("selects the tab of a ticket that is open and reads it again, and gives another ticket a tab of its own (J-2)", async () => {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await openTicket("EX-1");
    await expect(tabOf("jira:1")).toBeDisplayed();
    await openTicket("EX-2");
    await expect(tabOf("jira:2").$(".jira-tab-btn")).toHaveAttribute("aria-selected", "true");
    await expect($(".orca-jira-tab .orca-jira-title")).toHaveText("Fix the list");
    await tabOf("jira:1").$(".jira-tab-btn").click();
    await expect($(".orca-jira-tab .orca-jira-title")).toHaveText("Write the page");
    await openTicket("EX-1");
    await waitForCalls("jira_issue", 3);
    expect(await callsOf("jira_issue")).toEqual([{ ...here, key: "EX-1" }, { ...here, key: "EX-2" }, { ...here, key: "EX-1" }]);
    expect(await count("#jira-tabs .jira-tab")).toBe(2);
    await expect(tabOf("jira:1").$(".jira-tab-btn")).toHaveAttribute("aria-selected", "true");
  });

  it("shows the reason on a card when the ticket cannot be read, writes it to the log, and reads again with the button (J-2)", async () => {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await mock("jira_issue", rejects("Jira が 404 を返しました: no ticket"));
    await openTicket("EX-1");
    await waitForCard("Jira が 404 を返しました: no ticket");
    expect(await textsOf(CARD)).toEqual(["Jira が 404 を返しました: no ticket"]);
    expect((await logged()).some((l) => l.level === "error" && l.source === "jira")).toBe(true);
    expect(await count(".orca-jira-side")).toBe(0);
    await mock("jira_issue", detailOf["EX-1"]);
    await $('.orca-jira-tab-head .icon-btn[aria-label="再読み込み"]').click();
    await expect($(".orca-jira-tab .orca-jira-title")).toHaveText("Write the page");
    await waitForCount(CARDS, 0);
    // `mock` cleared the record: this is the read of the button.
    expect(await callsOf("jira_issue")).toEqual([{ ...here, key: "EX-1" }]);
  });

  it("says how many comments were read when Jira has more (J-2)", async () => {
    await openJira(jiraFixtures({ jira_details: { "EX-1": { ...detailOf["EX-1"], commentsTruncated: true } } }));
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await openTicket("EX-1");
    await waitForCount(".orca-jira-comments .orca-file-note", 1);
    expect(await textsOf(".orca-jira-comments .orca-file-note")).toEqual(["2 件で打ち切りました"]);
  });

  it("closes the tab with its close button, empties #jira-body, and opens a fresh tab afterwards (J-2)", async () => {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await openTicket("EX-1");
    await expect(tabOf("jira:1")).toBeDisplayed();
    await $("#jira-tabs .jira-tab .jira-tab-close").click();
    await expect($("#jira-tabs .jira-tab")).not.toExist();
    expect(await count("#jira-body > *")).toBe(0);
    expect(await callsOf("jira_issue")).toHaveLength(1);
    await openTicket("EX-1");
    await expect($(".orca-jira-tab .orca-jira-title")).toHaveText("Write the page");
    expect(await callsOf("jira_issue")).toHaveLength(2);
  });

  const FIELD = { status: 1, assignee: 2, sprint: 3, priority: 4 };
  const editButton = (field: number) => $(`.orca-jira-side-row:nth-child(${field}) .orca-jira-edit`);
  const sideTexts = () => textsOf(".orca-jira-side-row");
  const menuTexts = () => textsOf('.menu[role="menu"] [role="menuitem"]');
  const menuItem = async (index: number) => (await $$('.menu[role="menu"] [role="menuitem"]'))[index];
  async function openEditable() {
    await openJira(withTickets());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await openTicket("EX-1");
    await expect($(".orca-jira-tab .orca-jira-title")).toBeDisplayed();
  }
  const transitions = [
    { id: "11", status: "To Do", statusCategory: "new" },
    { id: "21", status: "Done", statusCategory: "done" },
    { id: "31", status: "In Progress", statusCategory: "indeterminate" },
  ];

  it("makes the four fields buttons, and leaves the labels and the parent as they are (J-2)", async () => {
    await openEditable();
    expect(await count(".orca-jira-side .orca-jira-edit")).toBe(4);
    expect(await count(".orca-jira-side-row:nth-child(5) button, .orca-jira-side-row:nth-child(6) button")).toBe(0);
    expect(await sideTexts()).toEqual(["ステータスIn Progress", "担当Mia", "スプリントSprint 12", "優先度High", "ラベルuiready", "親EX-100The epic"]);
    expect(await callsOf("jira_transitions")).toEqual([]);
    expect(await callsOf("jira_assignable")).toEqual([]);
    expect(await callsOf("jira_priorities")).toEqual([]);
  });

  it("offers the transitions of the ticket except its own status, takes one, and draws the new status in the tab and in the list (J-2)", async () => {
    await openEditable();
    await mock("jira_transitions", transitions);
    await mock("jira_transition", null);
    await editButton(FIELD.status).click();
    expect(await waitForCalls("jira_transitions")).toEqual([{ ...here, key: "EX-1" }]);
    await waitForCount('.menu[role="menu"]', 1);
    expect(await menuTexts()).toEqual(["To Do", "Done"]);
    await (await menuItem(1)).click();
    expect(await waitForCalls("jira_transition")).toEqual([{ ...here, key: "EX-1", transitionId: "21" }]);
    await expect($(".orca-jira-side-row:nth-child(1) .orca-jira-pill")).toHaveText("Done");
    await expect($(".orca-jira-side-row:nth-child(1) .orca-jira-pill")).toHaveAttribute("data-category", "done");
    await waitForCount('.orca-jira-issue[data-key="EX-1"]', 0);
    await pick("jira-status", "");
    await waitForCount('.orca-jira-issue[data-key="EX-1"]', 1);
    expect(await rowOf("EX-1")).toMatchObject({ status: "Done", category: "done", summaryLine: "none" });
    expect(await count(CARDS)).toBe(0);
    await expect(editButton(FIELD.status)).toBeEnabled();
  });

  it("shows the new value at once, keeps the fields off while Jira answers, and puts the old value back with the reason when Jira refuses (J-2)", async () => {
    await openEditable();
    await mock("jira_transitions", transitions);
    await mock("jira_transition", holds);
    await editButton(FIELD.status).click();
    await waitForCount('.menu[role="menu"]', 1);
    await (await menuItem(1)).click();
    await waitForCalls("jira_transition");
    await expect($(".orca-jira-side-row:nth-child(1) .orca-jira-pill")).toHaveText("Done");
    for (const field of Object.values(FIELD)) await expect(editButton(field)).toBeDisabled();
    await expect($('.orca-jira-tab-head .icon-btn[aria-label="再読み込み"]')).toBeDisabled();
    await release("jira_transition", rejects("Jira が 400 を返しました: resolution is required"));
    await expect($(".orca-jira-side-row:nth-child(1) .orca-jira-pill")).toHaveText("In Progress");
    await expect($(".orca-jira-side-row:nth-child(1) .orca-jira-pill")).toHaveAttribute("data-category", "indeterminate");
    expect(await textsOf(CARD)).toEqual(["Jira が 400 を返しました: resolution is required"]);
    expect((await logged()).some((l) => l.level === "error" && l.source === "jira")).toBe(true);
    expect(await rowOf("EX-1")).toMatchObject({ status: "In Progress", category: "indeterminate" });
    for (const field of Object.values(FIELD)) await expect(editButton(field)).toBeEnabled();
  });

  it("shows a card and no menu when the options cannot be read (J-2)", async () => {
    await openEditable();
    await mock("jira_transitions", rejects("Jira が認証を拒否しました（403）"));
    await editButton(FIELD.status).click();
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual(["Jira が認証を拒否しました（403）"]);
    expect(await count(".menu")).toBe(0);
    await expect(editButton(FIELD.status)).toBeEnabled();
    expect(await callsOf("jira_transition")).toEqual([]);
  });

  it("assigns the ticket to a person of the list, to no one, and not again to the one it has (J-2)", async () => {
    await openEditable();
    await mock("jira_assignable", [
      { accountId: "a1", displayName: "Ann" },
      { accountId: "m2", displayName: "Mia" },
    ]);
    await mock("jira_assign", null);
    await editButton(FIELD.assignee).click();
    expect(await waitForCalls("jira_assignable")).toEqual([{ ...here, key: "EX-1" }]);
    await waitForCount('.menu[role="menu"]', 1);
    expect(await menuTexts()).toEqual(["未割り当て", "Ann", "Mia"]);
    await expect($('.menu .menu-search[aria-label="担当を探す"]')).toBeDisplayed();
    await (await menuItem(2)).click();
    expect(await callsOf("jira_assign")).toEqual([]);
    await editButton(FIELD.assignee).click();
    await waitForCount('.menu[role="menu"]', 1);
    await (await menuItem(1)).click();
    expect(await waitForCalls("jira_assign")).toEqual([{ ...here, key: "EX-1", accountId: "a1" }]);
    await expect(editButton(FIELD.assignee)).toHaveText("Ann");
    await editButton(FIELD.assignee).click();
    await waitForCount('.menu[role="menu"]', 1);
    await (await menuItem(0)).click();
    await waitForCalls("jira_assign", 2);
    expect(await callsOf("jira_assign")).toEqual([
      { ...here, key: "EX-1", accountId: "a1" },
      { ...here, key: "EX-1", accountId: null },
    ]);
    await expect(editButton(FIELD.assignee)).toHaveText("未割り当て");
    await expect(editButton(FIELD.assignee)).toHaveElementClass("none");
  });

  it("gives the list the account of the person that the ticket is assigned to, so the assignee select finds it (J-2, #1544)", async () => {
    await openEditable();
    await mock("jira_assignable", [{ accountId: "a1", displayName: "Ann" }]);
    await mock("jira_assign", null);
    await editButton(FIELD.assignee).click();
    await waitForCount('.menu[role="menu"]', 1);
    await (await menuItem(1)).click();
    await waitForCalls("jira_assign");
    await expect(editButton(FIELD.assignee)).toHaveText("Ann");
    expect(await optionsOf("jira-assignee")).toEqual([["", "すべての担当者"], ["a1", "Ann"], [NONE, "未割り当て"]]);
    await pick("jira-assignee", "a1");
    await waitForCount("#jira-list .orca-jira-issue", 1);
    expect(await sectionsOf()).toEqual([["s12", "EX-1"]]);
    expect(await rowOf("EX-1")).toMatchObject({ assignee: "Ann" });
  });

  it("gives the ticket a priority of the list that Jira allows it, and says so when there is none to choose (J-2)", async () => {
    await openEditable();
    await mock("jira_priorities", [
      { id: "1", name: "Highest" },
      { id: "2", name: "High" },
    ]);
    await mock("jira_set_priority", null);
    await editButton(FIELD.priority).click();
    expect(await waitForCalls("jira_priorities")).toEqual([{ ...here, key: "EX-1" }]);
    await waitForCount('.menu[role="menu"]', 1);
    expect(await menuTexts()).toEqual(["Highest", "High"]);
    await (await menuItem(0)).click();
    expect(await waitForCalls("jira_set_priority")).toEqual([{ ...here, key: "EX-1", priorityId: "1" }]);
    await expect(editButton(FIELD.priority)).toHaveText("Highest");
    await mock("jira_priorities", []);
    await editButton(FIELD.priority).click();
    await waitForCount('.menu[role="menu"]', 1);
    expect(await menuTexts()).toEqual(["選べるものがありません"]);
    await expect(await menuItem(0)).toBeDisabled();
  });

  it("moves the ticket to a sprint of its board or to the backlog, and reads the sections of the list that were read again (J-2)", async () => {
    await openEditable();
    await mock("jira_sprints", [sprint12, sprint13]);
    await mock("jira_set_sprint", null);
    const before = { sprint: (await callsOf("jira_sprint_issues")).length };
    await editButton(FIELD.sprint).click();
    expect(await waitForCalls("jira_sprints")).toEqual([{ ...here, boardId: 1 }]);
    await waitForCount('.menu[role="menu"]', 1);
    expect(await menuTexts()).toEqual(["バックログ", "Sprint 12", "Sprint 13"]);
    await (await menuItem(2)).click();
    expect(await waitForCalls("jira_set_sprint")).toEqual([{ ...here, key: "EX-1", sprintId: 13 }]);
    await expect(editButton(FIELD.sprint)).toHaveText("Sprint 13");
    await waitForCalls("jira_sprint_issues", before.sprint + 1);
    expect(await callsOf("jira_backlog")).toEqual([]);
    await editButton(FIELD.sprint).click();
    await waitForCount('.menu[role="menu"]', 1);
    await (await menuItem(0)).click();
    await waitForCalls("jira_set_sprint", 2);
    expect(await callsOf("jira_set_sprint")).toEqual([
      { ...here, key: "EX-1", sprintId: 13 },
      { ...here, key: "EX-1", sprintId: null },
    ]);
    await expect(editButton(FIELD.sprint)).toHaveText("なし");
    expect(await count(CARDS)).toBe(0);
  });

  it("keeps the other rows of the list as they are, and does not read the ticket again after a change (J-2)", async () => {
    await openEditable();
    await mock("jira_transitions", transitions);
    await mock("jira_transition", null);
    await editButton(FIELD.status).click();
    await waitForCount('.menu[role="menu"]', 1);
    await (await menuItem(0)).click();
    await waitForCalls("jira_transition");
    await expect($(".orca-jira-side-row:nth-child(1) .orca-jira-pill")).toHaveText("To Do");
    expect(await rowOf("EX-1")).toMatchObject({ status: "To Do", category: "new" });
    expect(await rowOf("EX-3")).toMatchObject({ status: "To Do", category: "new" });
    expect(await rowOf("EX-2")).toMatchObject({ status: "In Review", category: "indeterminate" });
    expect(await callsOf("jira_issue")).toEqual([{ ...here, key: "EX-1" }]);
  });

  const descField = () => $("#jira-desc-input .ProseMirror");
  const commentField = () => $("#jira-comment-input .ProseMirror");
  const descText = () => browser.execute(() => document.querySelector<HTMLElement>(".orca-jira-main .orca-jira-desc > .md")?.innerText.trim() ?? null);
  const typeInto = async (field: () => ChainablePromiseElement, text: string) => {
    await browser.waitUntil(async () => (await field().getAttribute("contenteditable")) === "true");
    await field().click();
    await browser.keys(["Meta", "a"]);
    await browser.keys(text.split(""));
  };
  const pressSubmit = (selector: string) =>
    browser.execute(
      (s, once) => {
        if (!window.__e2e_once__(once)) return;
        const isMac = /Mac/.test(navigator.platform);
        document.querySelector(s)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true }));
      },
      selector,
      onceId(),
    );
  const original = detailOf["EX-1"].description;

  it("opens the editor on the description with its Markdown, and the cancel button gives the text back and sends nothing (J-2, #873)", async () => {
    await openEditable();
    expect(await count(".orca-jira-desc-edit")).toBe(1);
    expect(await count("#jira-desc-input")).toBe(0);
    await $(".orca-jira-desc-edit").click();
    await waitForCount("#jira-desc-input .ProseMirror", 1);
    await browser.waitUntil(async () => (await descField().getText()).includes("Show the ticket."));
    expect(await count(".orca-jira-main .orca-jira-desc > .md")).toBe(0);
    expect(await count(".orca-jira-desc-edit")).toBe(0);
    await expect($(".orca-jira-save")).toHaveText("保存");
    await expect($(".orca-jira-cancel")).toHaveText("キャンセル");
    await expect($('.orca-jira-tab-head .icon-btn[aria-label="再読み込み"]')).toBeDisabled();
    expect(await count(".orca-jira-tab [placeholder]")).toBe(0);
    await $(".orca-jira-cancel").click();
    expect(await count("#jira-desc-input")).toBe(0);
    expect(await descText()).toContain("Show the ticket.");
    await expect($('.orca-jira-tab-head .icon-btn[aria-label="再読み込み"]')).toBeEnabled();
    expect(await callsOf("jira_set_description")).toEqual([]);
  });

  it("sends the key, the Markdown it started from and the Markdown of the editor, and draws what Jira answers with (J-2, #873)", async () => {
    await openEditable();
    await mock("jira_set_description", "The new **description**");
    await $(".orca-jira-desc-edit").click();
    await typeInto(descField, "The new description");
    await $(".orca-jira-save").click();
    expect(await waitForCalls("jira_set_description")).toEqual([{ ...here, key: "EX-1", base: original, markdown: "The new description\n" }]);
    await waitForCount("#jira-desc-input", 0);
    expect(await descText()).toBe("The new description");
    expect(await $(".orca-jira-main .orca-jira-desc > .md strong").getText()).toBe("description");
    expect(await callsOf("jira_issue")).toEqual([{ ...here, key: "EX-1" }]);
    await $(".orca-jira-desc-edit").click();
    await browser.waitUntil(async () => (await descField().getText()).includes("The new description"));
    await $(".orca-jira-cancel").click();
    await mock("jira_set_description", "Again");
    await $(".orca-jira-desc-edit").click();
    await typeInto(descField, "Again");
    await pressSubmit("#jira-desc-input .ProseMirror");
    // `mock` cleared the record of the first save.
    expect(await waitForCalls("jira_set_description")).toEqual([{ ...here, key: "EX-1", base: "The new **description**", markdown: "Again\n" }]);
  });

  it("drops the answer of a read that was on its way when a description or a comment was saved, so that it does not put the old ticket back (J-2, #873)", async () => {
    await openEditable();
    const reload = $('.orca-jira-tab-head .icon-btn[aria-label="再読み込み"]');
    await mock("jira_issue", holds);
    await reload.click();
    await waitForCalls("jira_issue");
    await expect(reload).toBeDisabled();
    await mock("jira_set_description", "The new **description**");
    await $(".orca-jira-desc-edit").click();
    await typeInto(descField, "The new description");
    await $(".orca-jira-save").click();
    await waitForCalls("jira_set_description");
    await waitForCount("#jira-desc-input", 0);
    expect(await descText()).toBe("The new description");
    await expect(reload).toBeEnabled();
    const added = { author: "Me", created: "2026-11-25 10:00", body: "A new comment" };
    await mock("jira_add_comment", added);
    await $(".orca-jira-comment-add").click();
    await typeInto(commentField, "A new comment");
    await $(".orca-jira-comment-submit").click();
    await waitForCalls("jira_add_comment");
    await waitForCount("#jira-comment-input", 0);
    expect(await textsOf(".orca-jira-comments-head")).toEqual(["コメント 3 件"]);
    await release("jira_issue", detailOf["EX-1"]);
    await expect($(".orca-jira-tab .orca-jira-title")).toBeDisplayed();
    expect(await descText()).toBe("The new description");
    expect(await textsOf(".orca-jira-comments-head")).toEqual(["コメント 3 件"]);
    await expect(reload).toBeEnabled();
  });

  it("keeps the editor off while Jira answers, and keeps the typing with the reason in a card when Jira refuses (J-2, #873)", async () => {
    await openEditable();
    await mock("jira_set_description", holds);
    await $(".orca-jira-desc-edit").click();
    await typeInto(descField, "Typed text");
    await $(".orca-jira-save").click();
    await waitForCalls("jira_set_description");
    await expect($(".orca-jira-save")).toBeDisabled();
    await expect($(".orca-jira-cancel")).toBeDisabled();
    await expect(editButton(FIELD.status)).toBeDisabled();
    await expect(descField()).toHaveAttribute("contenteditable", "false");
    await release("jira_set_description", rejects("説明が Jira で変更されています。読み直してください"));
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual(["説明が Jira で変更されています。読み直してください"]);
    expect((await logged()).some((l) => l.level === "error" && l.source === "jira")).toBe(true);
    await expect($(".orca-jira-save")).toBeEnabled();
    await expect(descField()).toHaveAttribute("contenteditable", "true");
    expect(await descField().getText()).toBe("Typed text");
    await expect(editButton(FIELD.status)).toBeEnabled();
    await $(".orca-jira-cancel").click();
    expect(await descText()).toContain("Show the ticket.");
  });

  it("opens the field of a new comment, keeps its button off while it is empty, and adds the comment under the others (J-2, #873)", async () => {
    await openEditable();
    expect(await count("#jira-comment-input")).toBe(0);
    const added = { author: "Me", created: "2026-11-25 10:00", body: "A **new** comment" };
    await mock("jira_add_comment", added);
    await $(".orca-jira-comment-add").click();
    await waitForCount("#jira-comment-input .ProseMirror", 1);
    await expect($(".orca-jira-comment-submit")).toBeDisabled();
    await typeInto(commentField, "A new comment");
    await expect($(".orca-jira-comment-submit")).toBeEnabled();
    await $(".orca-jira-comment-submit").click();
    expect(await waitForCalls("jira_add_comment")).toEqual([{ ...here, key: "EX-1", markdown: "A new comment\n" }]);
    await waitForCount("#jira-comment-input", 0);
    expect(await textsOf(".orca-jira-comments-head")).toEqual(["コメント 3 件"]);
    expect((await textsOf(".orca-jira-comment"))[2]).toBe("Me2026-11-25 10:00A new comment");
    expect(await count(".orca-jira-comment-add")).toBe(1);
    expect(await callsOf("jira_issue")).toEqual([{ ...here, key: "EX-1" }]);
  });

  it("keeps the comment in its field with the reason in a card when Jira refuses, and drops it with the cancel button (J-2, #873)", async () => {
    await openEditable();
    await mock("jira_add_comment", holds);
    await $(".orca-jira-comment-add").click();
    await typeInto(commentField, "Kept text");
    await pressSubmit("#jira-comment-input .ProseMirror");
    await waitForCalls("jira_add_comment");
    await expect($(".orca-jira-comment-submit")).toBeDisabled();
    await expect($(".orca-jira-comment-cancel")).toBeDisabled();
    await release("jira_add_comment", rejects("Jira が 403 を返しました: no permission"));
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual(["Jira が 403 を返しました: no permission"]);
    expect(await commentField().getText()).toBe("Kept text");
    expect(await textsOf(".orca-jira-comments-head")).toEqual(["コメント 2 件"]);
    await $(".orca-jira-comment-cancel").click();
    expect(await count("#jira-comment-input")).toBe(0);
    await $(".orca-jira-comment-add").click();
    await browser.waitUntil(async () => (await commentField().getAttribute("contenteditable")) === "true");
    expect(await commentField().getText()).toBe("");
  });

  const closeButton = "#jira-tabs .jira-tab .jira-tab-close";
  // The page's own press: the driver's click focuses the button after the handler, which would take the focus back from the popup.
  const pressClose = () =>
    browser.execute(
      (selector, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(selector)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      },
      closeButton,
      onceId(),
    );
  const dialog = '.pop[role="alertdialog"]';

  it("closes at once with no draft: an editor that was not opened, an empty comment field and a cancelled description (J-2, Closing)", async () => {
    await openEditable();
    await $(".orca-jira-comment-add").click();
    await waitForCount("#jira-comment-input .ProseMirror", 1);
    await $(closeButton).click();
    await expect($("#jira-tabs .jira-tab")).not.toExist();
    expect(await count(dialog)).toBe(0);
    await openTicket("EX-1");
    await expect($(".orca-jira-tab .orca-jira-title")).toBeDisplayed();
    await $(".orca-jira-desc-edit").click();
    await browser.waitUntil(async () => (await descField().getText()).includes("Show the ticket."));
    await $(".orca-jira-cancel").click();
    await $(closeButton).click();
    await expect($("#jira-tabs .jira-tab")).not.toExist();
    expect(await count(dialog)).toBe(0);
  });

  it("asks before closing a tab with a comment typed, keeps the tab and the text on the cancel, and closes it with 「破棄して閉じる」 (J-2, Closing)", async () => {
    await openEditable();
    await $(".orca-jira-comment-add").click();
    await typeInto(commentField, "Half written");
    await pressClose();
    await expect($(dialog)).toBeDisplayed();
    expect(await textsOf(`${dialog} button`)).toEqual(["破棄して閉じる", "キャンセル"]);
    expect(await browser.execute(() => document.activeElement?.textContent)).toBe("キャンセル");
    await expect($("#jira-tabs .jira-tab")).toExist();
    await $(`${dialog} .text-btn:not(.danger)`).click();
    await expect($(dialog)).not.toExist();
    await expect($("#jira-tabs .jira-tab")).toExist();
    expect(await commentField().getText()).toBe("Half written");
    await $(closeButton).click();
    await expect($(dialog)).toBeDisplayed();
    await browser.keys("Escape");
    await expect($(dialog)).not.toExist();
    expect(await commentField().getText()).toBe("Half written");
    await $(closeButton).click();
    await $(`${dialog} .text-btn.danger`).click();
    await expect($(dialog)).not.toExist();
    await expect($("#jira-tabs .jira-tab")).not.toExist();
    expect(await count(".orca-jira-tab")).toBe(0);
    expect(await callsOf("jira_add_comment")).toEqual([]);
  });

  it("asks the same for a description that is being edited (J-2, Closing)", async () => {
    await openEditable();
    await $(".orca-jira-desc-edit").click();
    await browser.waitUntil(async () => (await descField().getText()).includes("Show the ticket."));
    await $(closeButton).click();
    await expect($(dialog)).toBeDisplayed();
    await $(`${dialog} .text-btn:not(.danger)`).click();
    await expect($("#jira-tabs .jira-tab")).toExist();
    await expect($("#jira-desc-input")).toExist();
    await $(closeButton).click();
    await $(`${dialog} .text-btn.danger`).click();
    await expect($("#jira-tabs .jira-tab")).not.toExist();
    expect(await callsOf("jira_set_description")).toEqual([]);
  });

  const created = jiraDetail("EX-9", { summary: "Brand new", sprint: "Sprint 13" });
  const projectsOf = [jiraProject("10000", "EX", "Example"), jiraProject("10001", "AB", "Alpha")];
  const typesOf = { 10000: [jiraIssueType("10001", "Task"), jiraIssueType("10002", "Bug")], 10001: [jiraIssueType("10003", "Story")] };
  const withNew = (extra: Record<string, unknown> = {}) => jiraFixtures({ jira_details: { ...detailOf, "EX-9": created }, jira_projects: projectsOf, jira_types_of: typesOf, jira_create_issue: { key: "EX-9", sprintError: null }, ...extra });
  const plus = () => $("#jira-new");
  const newField = (name: string) => $(`.orca-jira-new [aria-label="${name}"]`);
  const newDescField = () => $("#jira-new-desc-input .ProseMirror");
  const newOptions = (name: string) => browser.execute((n) => [...document.querySelectorAll<HTMLOptionElement>(`.orca-jira-new [aria-label="${n}"] option`)].map((o) => [o.value, o.textContent]), name);
  const pickNew = (name: string, value: string) =>
    browser.execute(
      (n, v) => {
        const field = document.querySelector<HTMLSelectElement>(`.orca-jira-new [aria-label="${n}"]`)!;
        field.value = v;
        field.dispatchEvent(new Event("change"));
      },
      name,
      value,
    );
  const submitNew = () => $(".orca-jira-new-submit");
  async function openNew(fixtures: Record<string, unknown> = withNew()) {
    await openJira(fixtures);
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await plus().click();
    await expect($(".orca-jira-new")).toBeDisplayed();
    await waitForCalls("jira_issue_types");
  }

  it("shows the plus only while a board is shown, and opens the tab of a new ticket that asks for the projects, the sprints of the board and the types of the first project (J-2, #874)", async () => {
    await openJira(jiraFixtures({ jira_settings: empty }));
    await expect($("#jira-conn")).toBeDisplayed();
    await expect(plus()).not.toBeDisplayed();
    await openNew();
    await expect(plus()).toBeDisplayed();
    await expect(tabOf("jira:1")).toBeDisplayed();
    await expect(tabOf("jira:1").$(".jira-tab-btn")).toHaveAttribute("aria-selected", "true");
    await expect(tabOf("jira:1").$(".jira-tab-title")).toHaveText("新しいチケット");
    await expect($(".orca-jira-tab-head .orca-edit-path")).toHaveText("新しいチケット");
    expect(await callsOf("jira_projects")).toEqual([here]);
    expect(await callsOf("jira_sprints")).toEqual([{ ...here, boardId: 1 }, { ...here, boardId: 1 }]);
    expect(await callsOf("jira_issue_types")).toEqual([{ ...here, projectId: "10000" }]);
    expect(await callsOf("jira_issue")).toEqual([]);
    expect(await newOptions("プロジェクト")).toEqual([["10000", "Example (EX)"], ["10001", "Alpha (AB)"]]);
    expect(await newOptions("種類")).toEqual([["10001", "Task"], ["10002", "Bug"]]);
    expect(await newOptions("スプリント")).toEqual([["", "バックログ"], ["12", "Sprint 12"], ["13", "Sprint 13"]]);
    expect(await newField("スプリント").getValue()).toBe("12");
    await expect(newField("件名")).toHaveValue("");
    await expect($("#jira-new-desc-input")).toExist();
    expect(await count(".orca-jira-tab [placeholder]")).toBe(0);
    await expect(submitNew()).toBeDisabled();
  });

  it("reads the types of another project when it is chosen, and keeps one tab for the form when the plus is pressed again (J-2, #874)", async () => {
    await openNew();
    await newField("件名").setValue("Typed first");
    await pickNew("プロジェクト", "10001");
    await waitForCalls("jira_issue_types", 2);
    expect(await callsOf("jira_issue_types")).toEqual([{ ...here, projectId: "10000" }, { ...here, projectId: "10001" }]);
    await browser.waitUntil(async () => JSON.stringify(await newOptions("種類")) === JSON.stringify([["10003", "Story"]]));
    await plus().click();
    await waitForCalls("jira_projects", 2);
    await expect(tabOf("jira:2")).not.toExist();
    expect(await count(".orca-jira-new")).toBe(1);
    await expect(newField("件名")).toHaveValue("Typed first");
    expect(await newField("プロジェクト").getValue()).toBe("10001");
  });

  it("keeps the button off until there is a summary, sends what the form holds, and turns the tab into the ticket's tab with the list read again (J-2, #874)", async () => {
    await openNew();
    const before = { sprint: (await callsOf("jira_sprint_issues")).length };
    await newField("件名").setValue("  Brand new ");
    await expect(submitNew()).toBeEnabled();
    await newField("件名").setValue("   ");
    await expect(submitNew()).toBeDisabled();
    await newField("件名").setValue("Brand new");
    await typeInto(newDescField, "Some **text**");
    await pickNew("プロジェクト", "10000");
    await pickNew("種類", "10002");
    await pickNew("スプリント", "13");
    await submitNew().click();
    expect(await waitForCalls("jira_create_issue")).toEqual([{ ...here, projectId: "10000", issueTypeId: "10002", summary: "Brand new", markdown: "Some **text**\n", sprintId: 13 }]);
    await expect(tabOf("jira:1").$(".jira-tab-title")).toHaveText("EX-9");
    await expect(tabOf("jira:1").$(".jira-tab-btn")).toHaveAttribute("aria-selected", "true");
    expect(await waitForCalls("jira_issue")).toEqual([{ ...here, key: "EX-9" }]);
    await expect($(".orca-jira-tab .orca-jira-title")).toHaveText("Brand new");
    expect(await count(".orca-jira-new")).toBe(0);
    await expect(tabOf("jira:2")).not.toExist();
    await waitForCalls("jira_sprint_issues", before.sprint + 1);
    expect(await count(CARDS)).toBe(0);
  });

  it("makes a ticket with the backlog as its sprint and sends it by Enter in the summary (J-2, #874)", async () => {
    await openNew();
    await pickNew("スプリント", "");
    await newField("件名").setValue("Brand new");
    await expect(submitNew()).toBeEnabled();
    await browser.keys("Enter");
    expect(await waitForCalls("jira_create_issue")).toEqual([{ ...here, projectId: "10000", issueTypeId: "10001", summary: "Brand new", markdown: expect.any(String), sprintId: null }]);
    await expect(tabOf("jira:1").$(".jira-tab-title")).toHaveText("EX-9");
  });

  it("shows Jira's refusal of the sprints on a warning card, keeps the form, makes the ticket with no sprint, and draws the sprints again when they can be read (J-2, #874, #1395)", async () => {
    await openJira(withNew());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    const refusal = "Jira が 400 を返しました: The board does not support sprints";
    await mock("jira_sprints", rejects(refusal));
    await plus().click();
    await expect($(".orca-jira-new")).toBeDisplayed();
    await waitForCalls("jira_issue_types");
    await waitForCard(refusal);
    expect(await count(WARN_CARDS)).toBe(1);
    expect(await newOptions("スプリント")).toEqual([["", "バックログ"]]);
    await expect(newField("スプリント")).toBeDisabled();
    expect(await newOptions("プロジェクト")).toEqual([["10000", "Example (EX)"], ["10001", "Alpha (AB)"]]);
    expect(await newOptions("種類")).toEqual([["10001", "Task"], ["10002", "Bug"]]);
    expect(await count(CARDS)).toBe(1);
    await newField("件名").setValue("Brand new");
    await expect(submitNew()).toBeEnabled();
    await submitNew().click();
    expect(await waitForCalls("jira_create_issue")).toEqual([{ ...here, projectId: "10000", issueTypeId: "10001", summary: "Brand new", markdown: expect.any(String), sprintId: null }]);
    await plus().click();
    await mock("jira_sprints", [sprint12, sprint13]);
    await $('.orca-jira-tab-head .icon-btn[aria-label="再読み込み"]').click();
    await waitForCalls("jira_sprints");
    await waitForCount(WARN_CARDS, 0);
    expect(await newOptions("スプリント")).toEqual([["", "バックログ"], ["12", "Sprint 12"], ["13", "Sprint 13"]]);
    await expect(newField("スプリント")).toBeEnabled();
  });

  it("keeps the fields off while Jira answers, and keeps the typing with the reason in a card when Jira refuses (J-2, #874)", async () => {
    await openNew();
    await mock("jira_create_issue", holds);
    await newField("件名").setValue("Kept summary");
    await typeInto(newDescField, "Kept text");
    await pressSubmit("#jira-new-desc-input .ProseMirror");
    await waitForCalls("jira_create_issue");
    await expect(submitNew()).toBeDisabled();
    await expect(newField("件名")).toBeDisabled();
    await expect(newField("プロジェクト")).toBeDisabled();
    await expect(newField("種類")).toBeDisabled();
    await expect(newField("スプリント")).toBeDisabled();
    await expect(newDescField()).toHaveAttribute("contenteditable", "false");
    await release("jira_create_issue", rejects("Jira が 400 を返しました: Epic Name is required"));
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual(["Jira が 400 を返しました: Epic Name is required"]);
    expect((await logged()).some((l) => l.level === "error" && l.source === "jira")).toBe(true);
    await expect(tabOf("jira:1").$(".jira-tab-title")).toHaveText("新しいチケット");
    await expect(newField("件名")).toHaveValue("Kept summary");
    await expect(newField("件名")).toBeEnabled();
    await expect(submitNew()).toBeEnabled();
    expect(await newDescField().getText()).toBe("Kept text");
    expect(await callsOf("jira_issue")).toEqual([]);
  });

  it("opens the ticket's tab and shows a card when the ticket was made but could not be put in the sprint (J-2, #874)", async () => {
    await openNew();
    await mock("jira_create_issue", { key: "EX-9", sprintError: "チケット EX-9 は作りましたが、スプリントに入れられませんでした: Jira が 400 を返しました: closed" });
    await newField("件名").setValue("Brand new");
    await expect(submitNew()).toBeEnabled();
    await submitNew().click();
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual(["チケット EX-9 は作りましたが、スプリントに入れられませんでした: Jira が 400 を返しました: closed"]);
    await expect(tabOf("jira:1").$(".jira-tab-title")).toHaveText("EX-9");
    expect(await waitForCalls("jira_issue")).toEqual([{ ...here, key: "EX-9" }]);
    expect(await count(".orca-jira-new")).toBe(0);
  });

  it("shows the reason on a card when the options cannot be read, and reads them again with the button (J-2, #874)", async () => {
    await openJira(withNew());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await mock("jira_projects", rejects("Jira が 403 を返しました: no scope"));
    await plus().click();
    await waitForCard("Jira が 403 を返しました: no scope");
    expect(await textsOf(CARD)).toEqual(["Jira が 403 を返しました: no scope"]);
    expect((await logged()).some((l) => l.level === "error" && l.source === "jira")).toBe(true);
    expect(await count(".orca-jira-new")).toBe(0);
    await mock("jira_projects", projectsOf);
    await $('.orca-jira-tab-head .icon-btn[aria-label="再読み込み"]').click();
    await expect($(".orca-jira-new")).toBeDisplayed();
    expect(await newOptions("プロジェクト")).toEqual([["10000", "Example (EX)"], ["10001", "Alpha (AB)"]]);
    await waitForCount(CARDS, 0);
  });

  it("says so when there is no project to create a ticket in, and when the types cannot be read (J-2, #874)", async () => {
    await openJira(withNew());
    await waitForCount("#jira-list .orca-jira-issue", 3);
    await mock("jira_projects", []);
    await plus().click();
    await waitForCount(".orca-jira-tab-body .orca-file-note", 1);
    expect(await textsOf(".orca-jira-tab-body .orca-file-note")).toEqual(["作れるプロジェクトがありません"]);
    await mock("jira_projects", projectsOf);
    await mock("jira_issue_types", rejects("Jira が 404 を返しました: no project"));
    await $('.orca-jira-tab-head .icon-btn[aria-label="再読み込み"]').click();
    await waitForCard("Jira が 404 を返しました: no project");
    expect(await textsOf(CARD)).toEqual(["Jira が 404 を返しました: no project"]);
  });
});
