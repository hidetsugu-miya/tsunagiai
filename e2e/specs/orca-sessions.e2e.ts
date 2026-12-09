import { callsOf, waitForCalls } from "../support";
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
    pinned: false,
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
    terminal: "term_1",
    lastSyncedAt: 1_700_000_120_000,
  };

  const sampleDetail = {
    session: sampleSession,
    files: [{ path: "src/main.rs", reads: 2, edits: 1 }],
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

  it("opens Sessions rail panel, toggles pin, and shows stats and links modals", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), {
      orca_terminal_read: ["$"],
      orca_files_list: { entries: [], total: 0 },
      orca_files_ignored: [],
      editor_settings: { autosaveMs: 100 },
      session_list: [sampleSession],
      session_live_bindings: [{ environment: null, terminal: "term_1", paneKey: null, agent: "claude", nativeId: "sess-1", sessionId: "local:claude:sess-1" }],
      session_detail: sampleDetail,
      session_pin: true,
    });
    await selectProject("example-app");
    await expect(selectedTab()).toBeDisplayed();
    await filesToggle().click();
    await $('#orca-rail [aria-label="セッション"]').click();
    await expect($("#orca-sessions")).toBeDisplayed();
    await waitForCalls("session_list", 1);

    await expect($(".orca-session-card-title")).toHaveText("Harness test research");

    // Open stats modal and switch to timeline
    await $(".orca-session-card .orca-session-act-stats").click();
    await expect($("#orca-session-modal")).toBeDisplayed();
    await expect($("#orca-session-modal-title")).toHaveText("セッションの統計");
    await expect($(".orca-ssum-grid")).toBeDisplayed();
    await $('.orca-smodal-tab=タイムライン').click();
    await expect($(".orca-stl-row.blocked")).toBeDisplayed();

    // Toggle pin inside modal
    await $("#orca-session-modal-pin").click();
    await waitForCalls("session_pin", 1);
    const pinCalls = await callsOf("session_pin");
    expect(pinCalls[0]).toEqual({ sessionId: "local:claude:sess-1", pinned: true });

    // Close modal and open links modal from bottom bar
    await $("#orca-session-modal-close").click();
    await expect($("#orca-session-modal")).not.toBeDisplayed();
    await $("#orca-session-bar-links").click();
    await expect($("#orca-session-modal")).toBeDisplayed();
    await expect($("#orca-session-modal-title")).toHaveText("このセッションのリンク");
    await expect($(".orca-slinks-title")).toHaveText("example-org/example-app #42");
  });
});
