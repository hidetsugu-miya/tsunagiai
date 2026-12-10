import { waitForCalls } from "../support";
import { filesToggle, openOrca, orcaOverview, sample, selectedTab, selectProject, worktrees } from "../orca-support";

describe("orca: Claude Code and Antigravity sessions (A-61)", () => {
  const sampleSession = {
    id: "local:claude:sess-1",
    machine: "local",
    environment: null,
    agent: "claude",
    nativeId: "sess-1",
    profile: null,
    cwd: "/tmp/example-app",
    branch: "main",
    title: "Harness test research",
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_120_000,
    truncated: false,
    nPrompt: 2,
    nRead: 3,
    nEdit: 2,
    nCmd: 4,
    nCmdFail: 1,
    nExternal: 1,
    nHookReject: 1,
    nUserReject: 0,
    nLinks: 2,
    tokIn: 1000,
    tokOut: 500,
    tokCacheRead: 2000,
    tokCacheWrite: 0,
    subTokTotal: 4000,
    activeMs: 45_000,
    terminal: "term_example-app",
    lastSyncedAt: 1_700_000_120_000,
  };

  const sampleDetail = {
    session: sampleSession,
    files: [{ path: "/tmp/example-app/src/main.rs", reads: 2, edits: 1 }],
    commands: [{ command: "git status", runs: 3, failures: 1 }],
    domains: [{ domain: "github.com", count: 1 }],
    denials: [{ target: "Bash", reason: "フックがブロック", count: 1 }],
    timeline: [
      { seq: 1, ts: 1_700_000_000_000, kind: "prompt", name: "prompt", durMs: null, status: "ok", summary: "Investigate test harness" },
      { seq: 2, ts: 1_700_000_005_000, kind: "command", name: "Bash", durMs: 1200, status: "ok", summary: "git status" },
      { seq: 3, ts: 1_700_000_010_000, kind: "reject", name: "Bash", durMs: 39, status: "hook_reject", summary: "Bash" },
    ],
    links: [
      { url: "https://github.com/example-org/example-app/pull/42", title: "example-org/example-app #42", kind: "pr", origin: "mentioned", failed: false },
      { url: "https://example.com/docs", title: "https://example.com/docs", kind: "other", origin: "referenced", failed: false },
    ],
  };

  it("opens Sessions rail panel, shows per-pane bar with link and stats buttons only, and switches modal category tabs", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), {
      orca_terminal_read: ["$"],
      orca_files_list: { entries: [], total: 0 },
      orca_files_ignored: [],
      editor_settings: { autosaveMs: 100 },
      session_list: [sampleSession],
      session_live_bindings: [{ environment: null, terminal: "term_example-app", paneKey: null, agent: "claude", nativeId: "sess-1", sessionId: "local:claude:sess-1" }],
      session_detail: sampleDetail,
    });
    await selectProject("example-app");
    await expect(selectedTab()).toBeDisplayed();
    await waitForCalls("session_list", 1);

    // Per-pane session bar is shown under the bound pane
    await expect($(".orca-pane-sbar")).toBeDisplayed();
    // It holds the link count and stats buttons, and no metrics or pin button
    await expect($(".orca-pane-sbar .orca-sbar-links")).toHaveText("2");
    await expect($(".orca-pane-sbar .orca-sbar-stats")).toBeDisplayed();
    await expect($$(".orca-pane-sbar .orca-sbar-btn")).toBeElementsArrayOfSize(2);
    await expect($(".orca-pane-sbar .orca-sbar-metrics")).not.toExist();
    await expect($(".orca-pane-sbar .orca-sbar-pin")).not.toExist();

    // Open Sessions rail panel and launch stats modal
    await filesToggle().click();
    await $('#orca-rail [aria-label="セッション"]').click();
    await expect($("#orca-sessions")).toBeDisplayed();
    await expect($(".orca-session-card-title")).toHaveText("Harness test research");
    // The card has stats, links and delete buttons, and the filters have no pin
    await expect($$(".orca-session-card .orca-session-act")).toBeElementsArrayOfSize(3);
    await expect($("#orca-sessions-f-pinned")).not.toExist();

    await $(".orca-session-card .orca-session-act-stats").click();
    await expect($("#orca-session-modal")).toBeDisplayed();
    // Files tab is selected by default with relative path
    await expect($('.orca-smodal-tab[data-tab="files"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".orca-ssum-path")).toHaveText("src/main.rs");

    // Switch to timeline tab
    await $('.orca-smodal-tab[data-tab="timeline"]').click();
    await expect($(".orca-stl-row.blocked")).toBeDisplayed();

    // Close modal and open links tab from per-pane session bar
    await $("#orca-session-modal-close").click();
    await expect($("#orca-session-modal")).not.toBeDisplayed();
    await $(".orca-pane-sbar .orca-sbar-links").click();
    await expect($("#orca-session-modal")).toBeDisplayed();
    await expect($('.orca-smodal-tab[data-tab="links"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".orca-slinks-title")).toHaveText("example-org/example-app #42");
  });

  it("hides the per-pane session bar when the tab has no matching session instead of falling back", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), {
      orca_terminal_read: ["$"],
      orca_files_list: { entries: [], total: 0 },
      orca_files_ignored: [],
      editor_settings: { autosaveMs: 100 },
      session_list: [{ ...sampleSession, terminal: "term_other" }],
      session_live_bindings: [],
    });
    await selectProject("example-app");
    await expect(selectedTab()).toBeDisplayed();
    await waitForCalls("session_list", 1);
    await expect($(".orca-pane-sbar")).not.toBeDisplayed();
  });
});
