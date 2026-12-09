import { boot, callsOf, count, inbox, jiraBoard, jiraDetail, jiraIssue, jiraIssues, jiraIssueType, jiraProject, jiraSprint, mock, orcaOverview, orcaRow, waitForCalls, waitForCount } from "../support";

describe("jira: the 2-pane screen and feat:jira group tab (J-2)", () => {
  const connected = { site: "https://example.atlassian.net", email: "me@example.com", hasToken: true, boardId: null };
  const empty = { site: "", email: "", hasToken: false, boardId: null };
  const here = { environment: null, project: "proj_example-app" };
  const board = jiraBoard(1, "Example board");
  const sprint12 = jiraSprint(12, "Sprint 12");
  const sprint13 = jiraSprint(13, "Sprint 13", "future");
  const issuesOf = {
    12: jiraIssues([
      jiraIssue("EX-1", "Write the page", "In Progress", "indeterminate"),
      jiraIssue("EX-2", "Fix the list", "Done", "done"),
      jiraIssue("EX-3", "Plan the work", "To Do"),
    ]),
    13: jiraIssues([jiraIssue("EX-4", "Draft the next step", "To Do")]),
  };
  const backlog = jiraIssues([jiraIssue("EX-5", "Clean up the old code", "To Do")]);
  const overview = orcaOverview([
    orcaRow("example-app", "main", "Task A"),
    orcaRow("example-api", "main", "Task B"),
  ]);

  const fixtures = (extra: Record<string, unknown> = {}) => ({
    inbox: inbox(),
    orca_overview: overview,
    jira_settings: connected,
    jira_myself: { accountId: null, displayName: "", emailAddress: null },
    jira_boards: [board],
    jira_sprints: [sprint12, sprint13],
    jira_issues_of: issuesOf,
    jira_backlog: backlog,
    jira_details: {
      "EX-1": jiraDetail("EX-1", { summary: "Write the page", status: "In Progress", statusCategory: "indeterminate", description: "Detail body 1" }),
      "EX-3": jiraDetail("EX-3", { summary: "Plan the work", status: "To Do", statusCategory: "new", description: "Detail body 3" }),
      "EX-9": jiraDetail("EX-9", { summary: "Created ticket", status: "To Do", statusCategory: "new", description: "" }),
    },
    ...extra,
  });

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

  it("opens feat:jira group tab and #jira 2-pane screen from #nav-jira, lists tickets, and opens/closes detail tabs in the right pane", async () => {
    await boot(fixtures());
    await $("#nav-jira").click();
    await expect($('#orca-ptabs .orca-ptab[data-feature="jira"]')).toExist();
    await expect($("#jira")).toBeDisplayed();
    await expect($("#jira-side")).toBeDisplayed();
    await expect($("#jira-main")).toBeDisplayed();
    await expect($("#jira-project-env")).toHaveText("このマシン");
    await waitForCount("#jira-list .orca-jira-issue", 2);
    expect(await callsOf("jira_settings")).toEqual([here]);

    // Filter to all statuses to reveal Done ticket EX-2.
    await pick("jira-status", "");
    await waitForCount("#jira-list .orca-jira-issue", 3);

    // Open EX-1 in the right pane tab bar.
    await $('#jira-list .orca-jira-issue[data-key="EX-1"]').click();
    await waitForCount("#jira-tabs .jira-tab", 1);
    await expect($('#jira-tabs .jira-tab-btn[aria-selected="true"] .jira-tab-title')).toHaveText("EX-1");
    await expect($("#jira-body .orca-jira-title")).toHaveText("Write the page");

    // Open EX-3 as a second tab and switch back to EX-1.
    await $('#jira-list .orca-jira-issue[data-key="EX-3"]').click();
    await waitForCount("#jira-tabs .jira-tab", 2);
    await expect($('#jira-tabs .jira-tab-btn[aria-selected="true"] .jira-tab-title')).toHaveText("EX-3");
    await expect($("#jira-body .orca-jira-title")).toHaveText("Plan the work");

    await $('#jira-list .orca-jira-issue[data-key="EX-1"]').click();
    await waitForCount("#jira-tabs .jira-tab", 2);
    await expect($('#jira-tabs .jira-tab-btn[aria-selected="true"] .jira-tab-title')).toHaveText("EX-1");

    // Close both tabs and confirm #jira-body is empty.
    await $('#jira-tabs .jira-tab-close[aria-label="EX-1を閉じる"]').click();
    await waitForCount("#jira-tabs .jira-tab", 1);
    await $('#jira-tabs .jira-tab-close[aria-label="EX-3を閉じる"]').click();
    await waitForCount("#jira-tabs .jira-tab", 0);
    expect(await count("#jira-body > *")).toBe(0);
  });

  it("shows the connection form when not connected, saves it, and loads tickets", async () => {
    await boot(fixtures({ jira_settings: empty }));
    await $("#nav-jira").click();
    await expect($("#jira-conn")).toBeDisplayed();
    await expect($("#jira-bar")).not.toBeDisplayed();
    const save = await mock("jira_save", connected);
    await $("#jira-site").setValue("https://example.atlassian.net");
    await $("#jira-email").setValue("me@example.com");
    await $("#jira-token").setValue("tok-1");
    await $("#jira-save").click();
    expect(await waitForCalls(save)).toEqual([{ ...here, site: "https://example.atlassian.net", email: "me@example.com", token: "tok-1" }]);
    await waitForCount("#jira-list .orca-jira-issue", 2);
    await expect($("#jira-conn")).not.toBeDisplayed();
    await expect($("#jira-bar")).toBeDisplayed();
  });

  it("opens a new ticket tab from #jira-new and switches project from #jira-project", async () => {
    await boot(
      fixtures({
        jira_projects: [jiraProject("10000", "EX", "Example")],
        jira_types_of: { "10000": [jiraIssueType("10001", "Task")] },
      }),
    );
    await $("#nav-jira").click();
    await waitForCount("#jira-list .orca-jira-issue", 2);

    await $("#jira-new").click();
    await waitForCount("#jira-tabs .jira-tab", 1);
    await expect($('#jira-tabs .jira-tab-btn[aria-selected="true"] .jira-tab-title')).toHaveText("新しいチケット");
    await expect($("#jira-body .orca-jira-new")).toBeDisplayed();

    // Switch project via #jira-project.
    const settings = await mock("jira_settings", empty);
    await pick("jira-project", JSON.stringify([null, "proj_example-api"]));
    expect(await waitForCalls(settings)).toEqual([{ environment: null, project: "proj_example-api" }]);
    await expect($("#jira-conn")).toBeDisplayed();
  });
});
