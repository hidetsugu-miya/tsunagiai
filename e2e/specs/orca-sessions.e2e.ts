import type { BotChatCursor } from "../../ts/bindings/BotChatCursor";
import type { BotChatEvent } from "../../ts/bindings/BotChatEvent";
import type { BotChatItem } from "../../ts/bindings/BotChatItem";
import type { OrcaBot } from "../../ts/bindings/OrcaBot";
import type { OrcaBotChat } from "../../ts/bindings/OrcaBotChat";
import type { OrcaBotPanel } from "../../ts/bindings/OrcaBotPanel";
import { botChatItem, CARD, callsOf, copiedTexts, count, emitEvent, holds, mock, mocks, onceId, orcaTerminal, orcaWorktree, rejects, release, sendBotChat, stubClipboard, textsOf, timers, waitForCalls, waitForCount, waitForText } from "../support";
import { fileRoot, fileRootIgnored, fileText, filesToggle, openOrca, orcaOverview, pickItem, sample, selectedTab, selectProject, worktrees } from "../orca-support";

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

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const bot = (id: string, name: string, avatar: string | null = null, environment: string | null = null): OrcaBot => ({ id, name, avatar, environment, folder: null, folderWorkspaceId: null, paused: false, agent: null, age: null, lastSay: null, chats: [] });
const chat = (chatId: string, title: string, age: string | null, home = false): OrcaBotChat => ({ chatId, title, preview: "", lastActiveAt: null, age, unread: false, home });
const ROWS = "#orca-bot-list .orca-bot";

const fillName = async (name: string) => $("#orca-bot-name").setValue(name);

async function openModal() {
  await $("#orca-group-add").click();
  await pickItem("ボットを作る");
  await expect($("#orca-bot-modal")).toBeDisplayed();
}

describe("orca: bots in the left list (A-64)", () => {
  it("reads the bots when the development screen is shown, and draws a row with the icon and the name for each", async () => {
    await openOrca(undefined, { orca_bots_list: [bot("b1", "mail-sorter", `data:image/png;base64,${PNG}`), bot("b2", "reviewer")] });
    await waitForCount(ROWS, 2);
    expect(await callsOf("orca_bots_list")).toHaveLength(1);
    expect(await textsOf("#orca-bot-list .orca-bot-name")).toEqual(["mail-sorter", "reviewer"]);
    await expect($('#orca-bot-list [data-bot-id="b1"] img.orca-bot-icon')).toHaveAttribute("src", `data:image/png;base64,${PNG}`);
    await expect($('#orca-bot-list [data-bot-id="b2"] .orca-bot-initial')).toHaveText("r");
    await expect($('#orca-bot-list .orca-bot-group:nth-child(1)')).toHaveAttribute("data-bot-color", "rose");
    await expect($('#orca-bot-list .orca-bot-group:nth-child(2)')).toHaveAttribute("data-bot-color", "amber");
    expect(await textsOf("#orca-bot-list .orca-bot-badge")).toEqual(["BOT", "BOT"]);
  });

  it("titles the row of a bot made on a saved environment's PC with its environment and marks the row, and leaves this Mac's row plain", async () => {
    await openOrca(undefined, { orca_bots_list: [bot("b1", "mail-sorter"), bot("b7", "reviewer", null, "pc-a")] });
    await waitForCount(ROWS, 2);
    expect(await textsOf("#orca-bot-list .orca-bot-name")).toEqual(["mail-sorter", "reviewer"]);
    await expect($('#orca-bot-list [data-bot-id="b7"]')).toHaveAttribute("title", "reviewer（pc-a）");
    await expect($('#orca-bot-list [data-bot-id="b7"]')).toHaveAttribute("data-environment", "pc-a");
    await expect($('#orca-bot-list [data-bot-id="b1"]')).toHaveAttribute("title", "mail-sorter");
    await expect($('#orca-bot-list [data-bot-id="b1"]')).not.toHaveAttribute("data-environment");
  });

  it("draws the place badge on the bot avatar, the last words of the Home Chat, and folds child chats with its fold button", async () => {
    const said = { ...bot("b1", "mail-sorter"), age: "4h", lastSay: "こんにちは！着手するチケットの URL を送ってください" };
    await openOrca(undefined, { orca_bots_list: [said, bot("b7", "reviewer", null, "pc-a")] });
    await waitForCount(ROWS, 2);
    const row = (id: string, part: string) => $(`#orca-bot-list [data-bot-id="${id}"] ${part}`);
    await expect(row("b1", ".orca-bot-age")).not.toExist();
    await expect(row("b1", ".orca-bot-last")).toHaveText("こんにちは！着手するチケットの URL を送ってください");
    await expect(row("b7", ".orca-bot-last")).toHaveText("");
    await expect(row("b1", ".orca-bot-avatar-wrap .orca-bot-place svg")).toExist();
    // This Mac and a saved environment have their own mark.
    const mark = (id: string) => row(id, ".orca-bot-place").getHTML({ includeSelectorTag: false });
    expect(await mark("b1")).not.toEqual(await mark("b7"));

    const foldBtn = $('#orca-bot-list .orca-bot-group:nth-child(1) .orca-bot-fold');
    await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
    expect(await count('#orca-bot-list [data-of-bot="b1"]')).toBe(1);
    await foldBtn.click();
    await expect(foldBtn).toHaveAttribute("aria-expanded", "false");
    expect(await count('#orca-bot-list [data-of-bot="b1"]')).toBe(0);
    await foldBtn.click();
    await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
    expect(await count('#orca-bot-list [data-of-bot="b1"]')).toBe(1);
  });

  it("draws the Home Chat under every row, and under it the open chats, each with its age", async () => {
    const chatty = { ...bot("b1", "mail-sorter"), chats: [chat("c1", "Home Chat", "4h", true), chat("c2", "ACME-123 の調査", "1d"), chat("c3", "", null)] };
    await openOrca(undefined, { orca_bots_list: [chatty, bot("b2", "reviewer")] });
    await waitForCount(ROWS, 2);
    const children = (id: string, part: string) => textsOf(`#orca-bot-list [data-of-bot="${id}"] ${part}`);
    expect(await children("b1", ".orca-bot-child-name")).toEqual(["Home Chat", "ACME-123 の調査", "チャット"]);
    expect(await children("b1", ".orca-bot-child-age")).toEqual(["4h", "1d"]);
    expect(await children("b2", ".orca-bot-child-name")).toEqual(["Home Chat"]);
    expect(await children("b2", ".orca-bot-child-age")).toEqual([]);
    expect(await textsOf("#orca-bot-list .orca-bot-name")).toEqual(["mail-sorter", "reviewer"]);
  });

  it("lists bots in the top-right + picker with filter tabs and opens a bot in its own bot-colored upper tab (#2658)", async () => {
    const HOME = "/home/example/.orca/bots/mail-sorter";
    const KEY = "folder-workspace:g1";
    const withHome = orcaOverview(sample(), [...worktrees(), orcaWorktree("bots", "mail-sorter", { path: HOME, projectKey: KEY })]);
    await openOrca(withHome, { orca_bots_list: [bot("b1", "mail-sorter", `data:image/png;base64,${PNG}`), bot("b2", "reviewer")], orca_terminal_read: ["$"] });
    await waitForCount(ROWS, 2);
    const [open, chatOpen, groupCreate] = await mocks({
      orca_bot_open: { path: HOME, projectKey: KEY },
      orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" },
      project_group_create: [],
    });
    await $(".orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    expect(await textsOf(".picker-filter-tab")).toEqual(["すべて", "プロジェクト", "ボット"]);
    await $('.picker-filter-tab[data-filter="bots"]').click();
    expect(await textsOf(".picker-bot-row .picker-bot-name")).toEqual(["mail-sorter", "reviewer"]);
    await $('.picker-bot-row[data-bot-id="b1"]').click();
    expect(await waitForCalls(open)).toEqual([{ environment: null, botId: "b1" }]);
    await waitForCalls(chatOpen);
    const botTab = $('.orca-ptab[data-bot-id="b1"]');
    await expect(botTab).toBeDisplayed();
    await expect(botTab).toHaveAttribute("data-bot-color", "rose");
    await expect(botTab.$(".orca-ptab-title")).toHaveText("mail-sorter");
    await expect(botTab.$("img.orca-ptab-bot-avatar")).toHaveAttribute("src", `data:image/png;base64,${PNG}`);
    expect(await callsOf(groupCreate)).toEqual([]);
  });

  it("opens the modal from the plus, and closes it with the close button and with Escape", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await expect($("#orca-bot-modal")).not.toExist();
    await openModal();
    await expect($("#orca-bot-name")).toBeDisplayed();
    await expect($("#orca-bot-purpose")).toBeDisplayed();
    await expect($("#orca-bot-prompt")).toBeDisplayed();
    await $("#orca-bot-close").click();
    await expect($("#orca-bot-modal")).not.toExist();
    await openModal();
    await browser.keys("Escape");
    await expect($("#orca-bot-modal")).not.toExist();
  });

  it("keeps 作成 off until the name is filled, and 画像を作る off until the image prompt is", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await openModal();
    await expect($("#orca-bot-create")).toBeDisabled();
    await expect($("#orca-bot-make")).toBeDisabled();
    await fillName("helper");
    await expect($("#orca-bot-create")).toBeEnabled();
    await expect($("#orca-bot-make")).toBeDisabled();
    await $("#orca-bot-prompt").setValue("封筒を抱えている。背景は黄色");
    await expect($("#orca-bot-make")).toBeEnabled();
  });

  it("makes the image from the prompt, shows it in the preview and keeps both buttons off while it is made", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await openModal();
    const image = await mock("orca_bot_image", holds);
    await fillName("helper");
    await $("#orca-bot-prompt").setValue("封筒を抱えている。背景は黄色");
    await $("#orca-bot-make").click();
    expect(await waitForCalls(image)).toEqual([{ prompt: "封筒を抱えている。背景は黄色" }]);
    await expect($("#orca-bot-make")).toBeDisabled();
    await expect($("#orca-bot-make")).toHaveAttribute("aria-busy", "true");
    await expect($("#orca-bot-create")).toBeDisabled();
    await expect($("#orca-bot-preview img")).not.toExist();
    await release(image, PNG);
    await expect($("#orca-bot-preview img")).toHaveAttribute("src", `data:image/png;base64,${PNG}`);
    await expect($("#orca-bot-make")).toBeEnabled();
    await expect($("#orca-bot-create")).toBeEnabled();
    expect(await callsOf(image)).toHaveLength(1);
  });

  it("drops an image that arrives after the modal was closed", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await openModal();
    const image = await mock("orca_bot_image", holds);
    await $("#orca-bot-prompt").setValue("帽子");
    await $("#orca-bot-make").click();
    await waitForCalls(image);
    await $("#orca-bot-close").click();
    await expect($("#orca-bot-modal")).not.toExist();
    await release(image, PNG);
    await openModal();
    await expect($("#orca-bot-preview img")).not.toExist();
    await expect($("#orca-bot-make")).toBeDisabled();
  });

  it("makes the bot and then gives it the image, reads the list again and closes the modal", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await openModal();
    const [image, create, upload, list] = await mocks({ orca_bot_image: PNG, orca_bot_create: holds, orca_bot_avatar_upload: bot("b9", "helper", `data:image/png;base64,${PNG}`), orca_bots_list: [] });
    await fillName("helper");
    await $("#orca-bot-purpose").setValue("届いたメールを分けて要約する");
    await $("#orca-bot-prompt").setValue("封筒を抱えている。背景は黄色");
    await $("#orca-bot-make").click();
    await waitForCalls(image);
    await expect($("#orca-bot-preview img")).toExist();
    await $("#orca-bot-create").click();
    expect(await waitForCalls(create)).toEqual([{ name: "helper", purpose: "届いたメールを分けて要約する" }]);
    await expect($("#orca-bot-create")).toBeDisabled();
    expect(await callsOf(upload)).toEqual([]);
    await mock(list, [bot("b9", "helper", `data:image/png;base64,${PNG}`)]);
    await release(create, bot("b9", "helper"));
    expect(await waitForCalls(upload)).toEqual([{ botId: "b9", png: PNG }]);
    await waitForCount(ROWS, 1);
    await expect($("#orca-bot-modal")).not.toExist();
    expect(await textsOf("#orca-bot-list .orca-bot-name")).toEqual(["helper"]);
    expect(await callsOf(create)).toHaveLength(1);
  });

  it("makes the bot without an image call when no image was made", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await openModal();
    const [create, upload] = await mocks({ orca_bot_create: bot("b3", "plain"), orca_bot_avatar_upload: bot("b3", "plain"), orca_bots_list: [bot("b3", "plain")] });
    await fillName("plain");
    await $("#orca-bot-create").click();
    expect(await waitForCalls(create)).toEqual([{ name: "plain", purpose: "" }]);
    await waitForCount(ROWS, 1);
    expect(await callsOf(upload)).toEqual([]);
    await expect($("#orca-bot-modal")).not.toExist();
  });

  it("reads the bots again when Rust says they changed, and draws the bot that was made outside the screen", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await expect($(ROWS)).not.toExist();
    const list = await mock("orca_bots_list", [bot("b6", "made-by-claude")]);
    await emitEvent("screen-bridge-changed", "bots");
    await waitForCount(ROWS, 1);
    expect(await textsOf("#orca-bot-list .orca-bot-name")).toEqual(["made-by-claude"]);
    expect(await callsOf(list)).toHaveLength(1);
  });

  it("redraws an existing bot's name and avatar when Rust says bots changed (#2622)", async () => {
    await openOrca(undefined, { orca_bots_list: [bot("b1", "mail-sorter")] });
    await waitForCount(ROWS, 1);
    await expect($('#orca-bot-list [data-bot-id="b1"] .orca-bot-name')).toHaveText("mail-sorter");
    await expect($('#orca-bot-list [data-bot-id="b1"] .orca-bot-initial')).toHaveText("m");
    const list = await mock("orca_bots_list", [bot("b1", "mail-helper", `data:image/png;base64,${PNG}`)]);
    await emitEvent("screen-bridge-changed", "bots");
    await waitForCalls(list, 1);
    await expect($('#orca-bot-list [data-bot-id="b1"] .orca-bot-name')).toHaveText("mail-helper");
    await expect($('#orca-bot-list [data-bot-id="b1"] img.orca-bot-icon')).toHaveAttribute("src", `data:image/png;base64,${PNG}`);
    await expect($('#orca-bot-list [data-bot-id="b1"] .orca-bot-initial')).not.toExist();
  });

  it("keeps the modal and its image when the bot cannot be made, and gives no image to a bot that was not made", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await openModal();
    const [, create, upload] = await mocks({ orca_bot_image: PNG, orca_bot_create: rejects("Orca に接続できません"), orca_bot_avatar_upload: bot("b4", "x") });
    await fillName("helper");
    await $("#orca-bot-prompt").setValue("帽子");
    await $("#orca-bot-make").click();
    await expect($("#orca-bot-preview img")).toExist();
    await $("#orca-bot-create").click();
    await waitForCalls(create);
    await waitForText(CARD, "Orca に接続できません");
    await expect($("#orca-bot-modal")).toBeDisplayed();
    await expect($("#orca-bot-preview img")).toExist();
    await expect($("#orca-bot-create")).toBeEnabled();
    expect(await callsOf(upload)).toEqual([]);
  });

  it("shows a card when the image cannot be given to the made bot, and does not make the bot again", async () => {
    await openOrca(undefined, { orca_bots_list: [] });
    await openModal();
    const [, create, upload] = await mocks({ orca_bot_image: PNG, orca_bot_create: bot("b5", "helper"), orca_bot_avatar_upload: rejects("画像が大きすぎます"), orca_bots_list: [bot("b5", "helper")] });
    await fillName("helper");
    await $("#orca-bot-prompt").setValue("帽子");
    await $("#orca-bot-make").click();
    await expect($("#orca-bot-preview img")).toExist();
    await $("#orca-bot-create").click();
    await waitForCalls(upload);
    await waitForText(CARD, "画像が大きすぎます");
    await waitForCount(ROWS, 1);
    await expect($("#orca-bot-modal")).not.toExist();
    expect(await callsOf(create)).toHaveLength(1);
  });
});

describe("orca: pressing a bot opens its Home Chat in the work pane (A-65, A-66)", () => {
  const HOME = "/home/example/.orca/bots/mail-sorter";
  // Orca gives every bot's home the project of its group of bots, so the key is shared and says nothing of the bot.
  const KEY = "folder-workspace:g1";
  const inHome = { path: HOME, projectKey: KEY };
  const inApp = { path: "/work/example-app", projectKey: "proj_example-app" };
  const botRow = (id: string) => $(`#orca-bot-list [data-bot-id="${id}"]`);
  const chatTab = (environment: string, id: string) => $(`.orca-tabs [data-tab="botchat:${environment}:${id}:home"] [role="tab"]`);
  const withHome = () => orcaOverview(sample(), [...worktrees(), orcaWorktree("bots", "mail-sorter", { path: HOME, projectKey: KEY })]);

  it("calls orca_bot_open with the bot's id and place, opens its home and selects the tab of its Home Chat, and makes no terminal", async () => {
    await openOrca(withHome(), { orca_bots_list: [bot("b1", "mail-sorter")], orca_terminal_read: ["$"] });
    await waitForCount(ROWS, 1);
    const [open, chat] = await mocks({ orca_bot_open: inHome, orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" } });
    await botRow("b1").click();
    expect(await waitForCalls(open)).toEqual([{ environment: null, botId: "b1" }]);
    const [call] = await waitForCalls(chat);
    expect({ ...(call as object), onEvent: undefined }).toEqual({ environment: null, botId: "b1", chatId: null, onEvent: undefined });
    await expect(chatTab("", "b1")).toHaveAttribute("aria-selected", "true");
    await expect($('.orca-tabs [data-tab="botchat::b1:home"] .orca-tab-title')).toHaveText("Home Chat");
    await expect(botRow("b1")).toHaveAttribute("aria-pressed", "true");
    expect(await callsOf("orca_terminal_create")).toEqual([]);
  });

  it("passes the saved environment of a bot that its PC made", async () => {
    await openOrca(undefined, { orca_bots_list: [bot("b1", "mail-sorter"), bot("b7", "reviewer", null, "pc-a")] });
    await waitForCount(ROWS, 2);
    const [open, chat] = await mocks({ orca_bot_open: inApp, orca_bot_chat_open: { id: "chat_7", sessionId: "sess_7" } });
    await botRow("b7").click();
    expect(await waitForCalls(open)).toEqual([{ environment: "pc-a", botId: "b7" }]);
    expect(((await waitForCalls(chat))[0] as { environment: string }).environment).toBe("pc-a");
    await expect(botRow("b7")).toHaveAttribute("aria-pressed", "true");
    await expect(botRow("b1")).toHaveAttribute("aria-pressed", "false");
  });

  it("opens the Home Chat from its child row and a chat from its own row, each in a tab of its own, and marks the rows", async () => {
    const chatty = { ...bot("b1", "mail-sorter"), chats: [chat("c1", "Home Chat", "4h", true), chat("c2", "ACME-123 の調査", "1d")] };
    await openOrca(withHome(), { orca_bots_list: [chatty], orca_terminal_read: ["$"] });
    await waitForCount(ROWS, 1);
    const [open, opened] = await mocks({ orca_bot_open: inHome, orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" } });
    const child = (chatId: string) => $(`#orca-bot-list [data-of-bot="b1"][data-chat-id="${chatId}"]`);
    await child("c2").click();
    expect(await waitForCalls(open)).toEqual([{ environment: null, botId: "b1" }]);
    const [call] = await waitForCalls(opened);
    expect({ ...(call as object), onEvent: undefined }).toEqual({ environment: null, botId: "b1", chatId: "c2", onEvent: undefined });
    await expect($('.orca-tabs [data-tab="botchat::b1:c2"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($('.orca-tabs [data-tab="botchat::b1:c2"] .orca-tab-title')).toHaveText("ACME-123 の調査");
    await expect(child("c2")).toHaveAttribute("aria-pressed", "true");
    await expect(botRow("b1")).toHaveAttribute("aria-pressed", "true");
    await expect($('#orca-bot-list [data-of-bot="b1"][data-chat-id=""]')).toHaveAttribute("aria-pressed", "false");
    await $('#orca-bot-list [data-of-bot="b1"][data-chat-id=""]').click();
    expect((await waitForCalls(opened, 2)).map((c) => (c as { chatId: string | null }).chatId)).toEqual(["c2", null]);
    await expect($('.orca-tabs [data-tab="botchat::b1:home"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect(child("c2")).toHaveAttribute("aria-pressed", "false");
    await expect($('#orca-bot-list [data-of-bot="b1"][data-chat-id=""]')).toHaveAttribute("aria-pressed", "true");
  });

  it("calls orca_bot_open once while the first press is still on its way", async () => {
    await openOrca(undefined, { orca_bots_list: [bot("b1", "mail-sorter")] });
    await waitForCount(ROWS, 1);
    const open = await mock("orca_bot_open", holds);
    await botRow("b1").click();
    await waitForCalls(open);
    await botRow("b1").click();
    expect(await callsOf(open)).toHaveLength(1);
    await release(open, inApp);
    await expect(botRow("b1")).toHaveAttribute("aria-pressed", "true");
  });

  it("opens one tab for a chat, so a second press selects it and the stream is opened once", async () => {
    await openOrca(withHome(), { orca_bots_list: [bot("b1", "mail-sorter")], orca_terminal_read: ["$"] });
    await waitForCount(ROWS, 1);
    const [open, chat] = await mocks({ orca_bot_open: inHome, orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" } });
    await botRow("b1").click();
    await waitForCalls(chat);
    await botRow("b1").click();
    await waitForCalls(open, 2);
    expect(await callsOf(chat)).toHaveLength(1);
    await waitForCount(".orca-tabs [data-tab^='botchat:']", 1);
  });

  it("shows a card and marks no row when the home cannot be opened", async () => {
    await openOrca(undefined, { orca_bots_list: [bot("b1", "mail-sorter")] });
    await waitForCount(ROWS, 1);
    const [open, chat] = await mocks({ orca_bot_open: rejects("このボットのフォルダが Orca の一覧にありません"), orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" } });
    await botRow("b1").click();
    await waitForCalls(open);
    await waitForText(CARD, "このボットのフォルダが Orca の一覧にありません");
    await expect(botRow("b1")).toHaveAttribute("aria-pressed", "false");
    expect(await callsOf(chat)).toEqual([]);
  });
});

describe("orca: the Home Chat of a bot (A-66)", () => {
  const HOME = "/home/example/.orca/bots/mail-sorter";
  const KEY = "folder-workspace:g1";
  const TAB = '.orca-tabs [data-tab="botchat::b1:home"]';
  const CHAT = ".orca-bchat";
  const text = (itemId: string, sequence: number, role: string, body: string, origin: string | null = null, revision = 1) => botChatItem(itemId, sequence, { kind: "message", role, text: body, origin }, revision);
  const snapshot = (items: BotChatItem[], extra: Partial<{ hasOlder: boolean; cursor: BotChatCursor | null; working: boolean | null; actionable: string[] | null }> = {}): BotChatEvent => ({ type: "snapshot", items, hasOlder: false, cursor: null, working: false, actionable: [], ...extra });
  const batch = (items: BotChatItem[], removed: string[] = [], extra: Partial<{ working: boolean | null; actionable: string[] | null }> = {}): BotChatEvent => ({ type: "batch", items, removed, working: null, actionable: null, ...extra });
  const field = () => $(`${CHAT} [id$="-input"] .ProseMirror`);
  const sendButton = () => $(`${CHAT} [id$="-send"]`);
  const pick = (selector: string, value: string) =>
    browser.execute(
      (once, css, v) => {
        if (!window.__e2e_once__(once)) return;
        const node = document.querySelector(css) as HTMLSelectElement;
        node.value = v;
        node.dispatchEvent(new Event("change", { bubbles: true }));
      },
      onceId(),
      selector,
      value,
    );
  // Opens the Home Chat of the bot b1 and leaves the stream waiting for the first event.
  const openChat = async (extra: Record<string, unknown> = {}) => {
    const withHome = orcaOverview(sample(), [...worktrees(), orcaWorktree("bots", "mail-sorter", { path: HOME, projectKey: KEY })]);
    await openOrca(withHome, { orca_bots_list: [{ ...bot("b1", "mail-sorter"), folder: "mail-sorter", folderWorkspaceId: "u1" }], orca_terminal_read: ["$"], orca_files_ignored: fileRootIgnored, ...timers({ orcaClock: 600000 }) });
    await waitForCount(ROWS, 1);
    await mocks({ orca_bot_open: { path: HOME, projectKey: KEY }, orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" }, orca_files_list: fileRoot(), ...extra });
    await $('#orca-bot-list [data-bot-id="b1"]').click();
    await waitForCalls("orca_bot_chat_open");
    await expect($(CHAT)).toBeDisplayed();
  };

  it("draws the rows of the snapshot: Markdown messages, the notice of a new bot, the owner's messages and a tool call folded to one line", async () => {
    await openChat();
    await sendBotChat(
      snapshot([
        text("m1", 1, "user", "Orca: you were just created. Start your first-run setup.", "bot-created"),
        text("m2", 2, "assistant", "**こんにちは！** 着手するチケットを教えてください"),
        text("m3", 3, "user", "ACME-123 です"),
        botChatItem("t1", 4, { kind: "toolCall", name: "Read", state: "completed", input: "ACME-123", output: "チケットの本文" }),
      ]),
    );
    await waitForCount(`${CHAT} .bc-msg`, 2);
    expect(await textsOf(`${CHAT} .bc-notice`)).toEqual(["ボットが作られました"]);
    await expect($(`${CHAT} .bc-msg.bot strong`)).toHaveText("こんにちは！");
    await expect($(`${CHAT} .bc-msg.me`)).toHaveText("ACME-123 です");
    await expect($(`${CHAT} .bc-tool`)).toHaveAttribute("aria-expanded", "false");
    expect(await textsOf(`${CHAT} .bc-tool span`)).toEqual(["▸", "Read", "ACME-123", "完了"]);
    await expect($(`${CHAT} .bc-tool-out`)).not.toExist();
    await $(`${CHAT} .bc-tool`).click();
    await expect($(`${CHAT} .bc-tool-out`)).toHaveText("チケットの本文");
    await $(`${CHAT} .bc-tool`).click();
    await expect($(`${CHAT} .bc-tool-out`)).not.toExist();
  });

  it("puts a changed row in the place of the row of its id by its revision, drops the removed ones and adds the new ones in order", async () => {
    await openChat();
    await sendBotChat(snapshot([text("m1", 1, "assistant", "読んでいます"), text("m2", 2, "assistant", "消える行")]));
    await waitForCount(`${CHAT} .bc-msg`, 2);
    await sendBotChat(batch([text("m1", 1, "assistant", "読み終わりました", null, 2), text("m3", 3, "assistant", "次の行")], ["m2"]));
    await waitForCount(`${CHAT} .bc-msg`, 2);
    expect(await textsOf(`${CHAT} .bc-msg`)).toEqual(["読み終わりました", "次の行"]);
    await sendBotChat(batch([text("m1", 1, "assistant", "古い版", null, 1)]));
    expect(await textsOf(`${CHAT} .bc-msg`)).toEqual(["読み終わりました", "次の行"]);
  });

  it("marks the chat seen when the tab is shown", async () => {
    await openChat();
    const seen = await waitForCalls("orca_bot_chat_seen");
    expect(seen[0]).toEqual({ environment: null, sessionIds: ["sess_1"] });
  });

  it("answers an approval with the option that is pressed, and draws it with no button once Orca resolves it", async () => {
    await openChat();
    const approve = await mock("orca_bot_chat_approve", true);
    const options = [
      { id: "allow", label: "許可" },
      { id: "allow_always", label: "常に許可" },
      { id: "deny", label: "拒否" },
    ];
    await sendBotChat(snapshot([botChatItem("a1", 1, { kind: "approval", title: "Bash を実行してよいですか？", options, resolved: false }, 3)], { actionable: ["a1"] }));
    await waitForCount(`${CHAT} .bc-card .bc-opt`, 3);
    await expect($(`${CHAT} .bc-card-title`)).toHaveText("Bash を実行してよいですか？");
    await $(`${CHAT} .bc-opt[data-option="allow_always"]`).click();
    expect(await waitForCalls(approve)).toEqual([{ environment: null, sessionId: "sess_1", itemId: "a1", revision: 3, optionId: "allow_always" }]);
    await sendBotChat(batch([botChatItem("a1", 1, { kind: "approval", title: "Bash を実行してよいですか？", options, resolved: true }, 4)]));
    await waitForCount(`${CHAT} .bc-card .bc-opt`, 0);
    await expect($(`${CHAT} .bc-card-title`)).toHaveText("Bash を実行してよいですか？");
  });

  it("shows an approval that Orca does not list as waiting with no button", async () => {
    await openChat();
    const options = [{ id: "allow", label: "許可" }];
    await sendBotChat(snapshot([botChatItem("a1", 1, { kind: "approval", title: "古い確認", options, resolved: false })], { actionable: [] }));
    await expect($(`${CHAT} .bc-card-title`)).toHaveText("古い確認");
    await expect($(`${CHAT} .bc-opt`)).not.toExist();
  });

  it("answers a question with one answer for each question, only once every question has an option", async () => {
    await openChat();
    const answer = await mock("orca_bot_chat_answer", true);
    const questions = [
      { id: "q1", text: "どの環境？", options: [{ id: "dev", label: "開発" }, { id: "prod", label: "本番" }], multiple: false },
      { id: "q2", text: "通知は？", options: [{ id: "mail", label: "メール" }, { id: "slack", label: "Slack" }], multiple: true },
    ];
    await sendBotChat(snapshot([botChatItem("q", 1, { kind: "question", questions, resolved: false, single: false }, 2)], { actionable: ["q"] }));
    await waitForCount(`${CHAT} .bc-question`, 2);
    await expect($(`${CHAT} .bc-submit`)).toBeDisabled();
    await $(`${CHAT} .bc-opt[data-option="prod"]`).click();
    await expect($(`${CHAT} .bc-submit`)).toBeDisabled();
    await $(`${CHAT} .bc-opt[data-option="dev"]`).click();
    await expect($(`${CHAT} .bc-opt[data-option="prod"]`)).toHaveAttribute("aria-pressed", "false");
    await $(`${CHAT} .bc-opt[data-option="mail"]`).click();
    await $(`${CHAT} .bc-opt[data-option="slack"]`).click();
    await expect($(`${CHAT} .bc-submit`)).toBeEnabled();
    await $(`${CHAT} .bc-submit`).click();
    expect(await waitForCalls(answer)).toEqual([
      {
        environment: null,
        sessionId: "sess_1",
        itemId: "q",
        revision: 2,
        answers: [
          { questionId: "q1", optionIds: ["dev"] },
          { questionId: "q2", optionIds: ["mail", "slack"] },
        ],
      },
    ]);
  });

  it("answers a row that Orca takes by an option alone as soon as the option is pressed, with the empty question id", async () => {
    await openChat();
    const answer = await mock("orca_bot_chat_answer", true);
    const questions = [{ id: "", text: "続けますか？", options: [{ id: "yes", label: "はい" }, { id: "no", label: "いいえ" }], multiple: false }];
    await sendBotChat(snapshot([botChatItem("q", 1, { kind: "question", questions, resolved: false, single: true })], { actionable: ["q"] }));
    await $(`${CHAT} .bc-opt[data-option="yes"]`).click();
    expect(await waitForCalls(answer)).toEqual([{ environment: null, sessionId: "sess_1", itemId: "q", revision: 1, answers: [{ questionId: "", optionIds: ["yes"] }] }]);
  });

  it("shows the stop button while the bot works and calls orca_bot_chat_cancel with it", async () => {
    await openChat();
    const cancel = await mock("orca_bot_chat_cancel", true);
    await sendBotChat(snapshot([text("m1", 1, "assistant", "調べています")], { working: false }));
    await expect($(`${CHAT} .bc-stop`)).not.toBeDisplayed();
    await sendBotChat(batch([], [], { working: true }));
    await expect($(`${CHAT} .bc-stop`)).toBeDisplayed();
    await $(`${CHAT} .bc-stop`).click();
    expect(await waitForCalls(cancel)).toEqual([{ environment: null, sessionId: "sess_1" }]);
    await sendBotChat(batch([], [], { working: false }));
    await expect($(`${CHAT} .bc-stop`)).not.toBeDisplayed();
  });

  it("sends what is typed in the composer with orca_bot_chat_send, and empties the composer", async () => {
    await openChat();
    const send = await mock("orca_bot_chat_send", true);
    await sendBotChat(snapshot([]));
    await expect(sendButton()).toBeDisabled();
    await field().setValue("チケットは ACME-123 です");
    await expect(sendButton()).toBeEnabled();
    await sendButton().click();
    expect(await waitForCalls(send)).toEqual([{ environment: null, sessionId: "sess_1", text: "チケットは ACME-123 です" }]);
    await expect(sendButton()).toBeDisabled();
    await expect(field()).toHaveText("");
  });

  it("keeps what was typed and shows the message when the send fails", async () => {
    await openChat();
    await mock("orca_bot_chat_send", rejects("Orca が受け取りませんでした（コード: session_not_ready）"));
    await sendBotChat(snapshot([]));
    await field().setValue("もう一度");
    await sendButton().click();
    await waitForText(CARD, "session_not_ready");
    await expect(field()).toHaveText("もう一度");
  });

  it("reads the rows before the oldest one when the button above is pressed, and puts them in front", async () => {
    await openChat();
    const history = await mock("orca_bot_chat_history", { items: [text("m1", 1, "assistant", "最初の行")], hasOlder: false, cursor: null });
    await sendBotChat(snapshot([text("m2", 2, "assistant", "二つ目の行")], { hasOlder: true, cursor: { epoch: "e1", sequence: 2 } }));
    await waitForCount(`${CHAT} .bc-older`, 1);
    await $(`${CHAT} .bc-older`).click();
    expect(await waitForCalls(history)).toEqual([{ environment: null, sessionId: "sess_1", before: { epoch: "e1", sequence: 2 }, limit: 50 }]);
    await waitForCount(`${CHAT} .bc-msg`, 2);
    expect(await textsOf(`${CHAT} .bc-msg`)).toEqual(["最初の行", "二つ目の行"]);
    await waitForCount(`${CHAT} .bc-older`, 0);
  });

  it("lists the models and the efforts that Orca offers, sets a chosen one and reads the options again", async () => {
    const offered = (model: string, effort: string) => ({ models: [{ id: "opus", label: "Opus" }, { id: "sonnet", label: "Sonnet" }], efforts: [{ id: "low", label: "low" }, { id: "medium", label: "medium" }], model, effort });
    await openChat({ orca_bot_chat_options: offered("opus", "medium") });
    await expect($(`${CHAT} .bc-model`)).toHaveValue("opus");
    await expect($(`${CHAT} .bc-effort`)).toHaveValue("medium");
    const [set, options] = await mocks({ orca_bot_chat_set_option: true, orca_bot_chat_options: offered("sonnet", "low") });
    await pick(`${CHAT} .bc-model`, "sonnet");
    expect(await waitForCalls(set)).toEqual([{ environment: null, sessionId: "sess_1", key: "model", value: "sonnet" }]);
    await waitForCalls(options);
    await expect($(`${CHAT} .bc-effort`)).toHaveValue("low");
  });

  it("tells that the stream is down, and draws the rows again when it is set again", async () => {
    await openChat();
    await sendBotChat(snapshot([text("m1", 1, "assistant", "読んでいます")]));
    await sendBotChat({ type: "error", message: "つながりが切れました。もう一度つなぎます" });
    await waitForText(`${CHAT} .bc-note`, "つながりが切れました。もう一度つなぎます");
    await sendBotChat({ type: "reset", items: [text("m1", 1, "assistant", "つなぎ直しました")], hasOlder: false, cursor: null, working: false, actionable: [] });
    await waitForCount(`${CHAT} .bc-note`, 0);
    expect(await textsOf(`${CHAT} .bc-msg`)).toEqual(["つなぎ直しました"]);
  });

  it("takes the note of a cut away when the stream is set again with a batch of catch-up rows", async () => {
    await openChat();
    await sendBotChat(snapshot([text("m1", 1, "assistant", "読んでいます")]));
    await sendBotChat({ type: "ended" });
    await waitForText(`${CHAT} .bc-note`, "会話とのつながりが切れました");
    await sendBotChat(batch([text("m2", 2, "assistant", "続きです")]));
    await waitForCount(`${CHAT} .bc-note`, 0);
    expect(await textsOf(`${CHAT} .bc-msg`)).toEqual(["読んでいます", "続きです"]);
  });

  it("shows the reason in the tab when the chat cannot be opened", async () => {
    await openChat({ orca_bot_chat_open: rejects("この会話を開けませんでした") });
    await waitForText(`${CHAT} .bc-note`, "この会話を開けませんでした");
  });

  it("ends the stream when the tab is closed", async () => {
    await openChat();
    const close = await mock("orca_bot_chat_close", null);
    await $(`${TAB} .orca-tab-close`).click();
    expect(await waitForCalls(close)).toEqual([{ id: "chat_1" }]);
    await expect($(TAB)).not.toExist();
  });
});

describe("orca: the panel of a bot at the right of the work pane (A-65)", () => {
  const HOME = "/home/example/.orca/bots/mail-sorter";
  // Orca gives every bot's home the project of its group of bots, so the key is shared and says nothing of the bot.
  const KEY = "folder-workspace:g1";
  const withFolder = (): OrcaBot => ({ ...bot("b1", "mail-sorter"), folder: "mail-sorter", folderWorkspaceId: "u1" });
  const answer = (): OrcaBotPanel => ({
    name: "mail-sorter",
    lastSay: "今朝の返信を三件下書きしました",
    items: [{ uid: "i1", title: "請求書に返信する", status: "needs_you" }],
    lookAround: { on: true, every: "every-4h" },
    tidyUp: { on: false, every: "night" },
    chats: [{ chatId: "c1", title: "Home Chat", preview: "今朝の返信を三件下書きしました", lastActiveAt: 1_700_000_000_000, age: null, unread: true, home: true }],
    connectorStatus: "signed-out",
    connectors: [
      { source: "slack", linked: true },
      { source: "google", linked: false },
      { source: "linear", linked: false },
      { source: "github", linked: true },
    ],
    agent: "claude",
    agents: ["claude", "antigravity"],
    paused: false,
    permissionMode: "auto",
    projectId: null,
    itemsStale: "5",
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
    members: 2,
    memoryFiles: 3,
    tools: 4,
    skills: 1,
  });
  const withHome = () =>
    orcaOverview(sample(), [...worktrees(), orcaWorktree("bots", "mail-sorter", { path: HOME, projectKey: KEY })]);
  const pressBot = async (panel: unknown = answer()) => {
    await openOrca(withHome(), { orca_bots_list: [withFolder()], orca_terminal_read: ["$"], orca_files_ignored: fileRootIgnored, ...timers({ orcaClock: 600000 }) });
    await waitForCount(ROWS, 1);
    await mocks({ orca_bot_open: { path: HOME, projectKey: KEY }, orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" }, orca_bot_panel: panel, orca_files_list: fileRoot() });
    await $('#orca-bot-list [data-bot-id="b1"]').click();
    await expect($("#orca-bot-panel")).toBeDisplayed();
  };
  const tab = (id: string) => $(`#orca-bot-tab-${id}`);
  const openSettings = async (panel: unknown = answer()) => {
    await pressBot(panel);
    await waitForText("#orca-bot-body", "請求書に返信する");
    await $("#orca-bot-more").click();
    await waitForCount('.menu button[role="menuitem"]', 6);
    await (await $$('.menu button[role="menuitem"]'))[1].click();
    await waitForText("#orca-bot-body", "設定");
  };
  // Value, then `change`, as the user does: the real WebView's select popup is not driven.
  const pick = (id: string, value: string) =>
    browser.execute(
      (once, select, v) => {
        if (!window.__e2e_once__(once)) return;
        const node = document.getElementById(select) as HTMLSelectElement;
        node.value = v;
        node.dispatchEvent(new Event("change", { bubbles: true }));
      },
      onceId(),
      id,
      value,
    );
  const updates = async () => (await waitForCalls("orca_bot_update")).map((c) => (c as { updates: unknown }).updates);

  it("reads the panel of the bot that was pressed and shows the home tab, with no last words in the head", async () => {
    await pressBot();
    expect(await waitForCalls("orca_bot_panel")).toEqual([{ environment: null, botId: "b1" }]);
    await expect(tab("home")).toHaveAttribute("aria-selected", "true");
    await waitForText("#orca-bot-body", "請求書に返信する");
    await waitForText("#orca-bot-body", "確認待ち");
    expect(await textsOf("#orca-bot-body .orca-bot-section h4")).toEqual(["項目", "自動化"]);
    expect(await textsOf("#orca-bot-body .orca-bot-section:last-child .orca-bot-row")).toEqual(["メモリーを整理毎晩オフ", "見回り4時間ごとオン"]);
  });

  it("shows no gear and no last words in the head, and only the dots as its button", async () => {
    await pressBot();
    await waitForText("#orca-bot-body", "請求書に返信する");
    await expect($("#orca-bot-settings")).not.toExist();
    await expect($(".orca-bot-say")).not.toExist();
    expect(await $("#orca-bot-head").getText()).not.toContain("今朝の返信を三件下書きしました");
    await waitForCount("#orca-bot-head button", 1);
    await expect($("#orca-bot-more")).toBeDisplayed();
  });

  it("draws the four tabs as icon buttons that name themselves with aria-label", async () => {
    await pressBot();
    const labels = { home: "ホーム", connectors: "コネクター", chats: "チャット", files: "ファイル" };
    for (const [id, label] of Object.entries(labels)) {
      await expect(tab(id)).toHaveAttribute("aria-label", label);
      await expect(tab(id)).toHaveAttribute("role", "tab");
      await expect($(`#orca-bot-tab-${id} svg`)).toExist();
      expect(await tab(id).getText()).toBe("");
    }
  });

  it("switches between the four tabs, and the connectors and the chats show what Orca answered", async () => {
    await pressBot();
    await waitForText("#orca-bot-body", "請求書に返信する");
    await tab("connectors").click();
    await expect(tab("connectors")).toHaveAttribute("aria-selected", "true");
    await expect(tab("home")).toHaveAttribute("aria-selected", "false");
    expect(await textsOf("#orca-bot-body .orca-bot-row")).toEqual(["サインイン未サインイン", "Slack連携済み", "Google未連携", "Linear未連携", "GitHub連携済み"]);
    await tab("chats").click();
    await waitForText("#orca-bot-body", "Home Chat");
    await expect($("#orca-bot-body .orca-bot-row")).toHaveAttribute("data-unread", "true");
    await tab("files").click();
    await expect($("#orca-bot-files")).toBeDisplayed();
    await expect($("#orca-bot-body")).not.toBeDisplayed();
  });

  it("lists the files of the bot's folder workspace on the files tab, selected as folder:{id}", async () => {
    await pressBot();
    const calls = await waitForCalls("orca_files_list");
    expect(calls.map((c) => (c as { path: string }).path)).toEqual(["folder:u1"]);
    await tab("files").click();
    await waitForCount("#orca-files-tree .orca-file", 4);
    await expect($("#orca-files")).toBeDisplayed();
    await expect($("#orca-rail")).not.toBeDisplayed();
  });

  it("shows no card and keeps the tabs when the read of the panel fails", async () => {
    await pressBot(rejects("読めません"));
    await waitForCalls("orca_bot_panel");
    await expect(tab("chats")).toBeDisplayed();
    await tab("chats").click();
    await expect($(CARD)).not.toBeDisplayed();
  });

  it("takes the panel away and gives the file pane back when another project is selected", async () => {
    await pressBot();
    await selectProject("example-app");
    await expect($("#orca-bot-panel")).not.toBeDisplayed();
    expect(await $("#orca-bot-files #orca-files").isExisting()).toBe(false);
    await expect($("#orca-rail")).toBeDisplayed();
  });

  it("shows each bot at its own home when two bots are in the same project, found by the worktree of the selected tab", async () => {
    const OTHER_HOME = "/home/example/.orca/bots/reviewer";
    const other = (): OrcaBot => ({ ...bot("b2", "reviewer"), folder: "reviewer", folderWorkspaceId: "u2" });
    const both = orcaOverview(sample(), [...worktrees(), orcaWorktree("bots", "mail-sorter", { path: HOME, projectKey: KEY }), orcaWorktree("bots", "reviewer", { path: OTHER_HOME, projectKey: KEY })]);
    await openOrca(both, { orca_bots_list: [withFolder(), other()], orca_terminal_read: ["$"], orca_files_ignored: fileRootIgnored, ...timers({ orcaClock: 600000 }) });
    await waitForCount(ROWS, 2);
    await mocks({ orca_bot_open: { path: HOME, projectKey: KEY }, orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" }, orca_bot_panel: answer(), orca_files_list: fileRoot() });
    await $('#orca-bot-list [data-bot-id="b1"]').click();
    await expect($("#orca-bot-panel")).toBeDisplayed();
    await mocks({ orca_bot_open: { path: OTHER_HOME, projectKey: KEY } });
    await $('#orca-bot-list [data-bot-id="b2"]').click();
    expect((await waitForCalls("orca_bot_panel", 2)).map((c) => (c as { botId: string }).botId)).toEqual(["b1", "b2"]);
    expect((await callsOf("orca_files_list")).map((c) => (c as { path: string }).path)).toContain("folder:u2");
  });

  it("keeps the rail on a tab whose folder only looks like a bot's home, under a bots folder that is no bot's root", async () => {
    const LOOKALIKE = "/home/example/work/bots/mail-sorter";
    const ov = orcaOverview(sample(), [...worktrees(), orcaWorktree("example-app", "mail-sorter", { path: LOOKALIKE })], {
      terminals: [orcaTerminal("example-app", "zsh", { handle: "term_look", path: LOOKALIKE })],
    });
    await openOrca(ov, { orca_bots_list: [withFolder()], orca_terminal_read: ["$"], orca_files_ignored: fileRootIgnored, ...timers({ orcaClock: 600000 }) });
    await mocks({ orca_files_list: fileRoot() });
    await selectProject("example-app");
    await expect($('.orca-tabs [data-tab="orca:term_look"] [role="tab"]')).toBeDisplayed();
    await $('.orca-tabs [data-tab="orca:term_look"] [role="tab"]').click();
    await expect($('.orca-tabs [data-tab="orca:term_look"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($("#orca-rail")).toBeDisplayed();
    await expect($("#orca-bot-panel")).not.toBeDisplayed();
  });

  describe("when the tab of the bot's home is split to the right (A-57, A-65)", () => {
    const BOT_TAB = '.orca-ptab[data-bot-id="b1"] .orca-ptab-btn';
    const APP_TAB = '.orca-ptab[data-project="proj_example-app"] .orca-ptab-btn';
    const splitBotTab = async () => {
      await pressBot();
      await selectProject("example-app");
      await $(BOT_TAB).click();
      await expect($("#orca-bot-panel")).toBeDisplayed();
      await browser.execute((once, selector) => window.__e2e_once__(once) && document.querySelector(selector)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId(), BOT_TAB);
      await pickItem("右に分割");
      await waitForCount(".orca-gpane", 2);
    };

    it("shows the panel at the right of the pane that holds the home, with the rail of that pane hidden", async () => {
      await splitBotTab();
      await expect($('.orca-gpane[data-gpane="p2"] #orca-bot-panel')).toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p2"] #orca-rail')).not.toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p2"] .orca-rail-aux')).not.toBeDisplayed();
      await expect($('.orca-gpane[data-gpane="p1"] .orca-rail-aux')).toBeDisplayed();
    });

    it("moves the panel and the rail with the focus between the panes", async () => {
      await splitBotTab();
      await $(APP_TAB).click();
      await expect($('.orca-gpane[data-gpane="p1"] #orca-rail')).toBeDisplayed();
      await expect($("#orca-bot-panel")).not.toBeDisplayed();
      await $(BOT_TAB).click();
      await expect($('.orca-gpane[data-gpane="p2"] #orca-bot-panel')).toBeDisplayed();
      await expect($("#orca-rail")).not.toBeDisplayed();
    });
  });

  it("opens the settings from the dots, shows what Orca answered and goes back", async () => {
    await openSettings();
    await expect(tab("home")).not.toBeDisplayed();
    expect(await textsOf("#orca-bot-body .orca-bot-crumb")).toEqual(["‹ mail-sorter / 設定"]);
    const ids = ["agent", "permission", "project", "stale", "look-every", "tidy-every"].map((k) => `orca-bot-set-${k}`);
    expect(await browser.execute((list) => list.map((id) => (document.getElementById(id) as HTMLSelectElement).value), ids)).toEqual(["claude", "auto", "", "5", "every-4h", "night"]);
    const switches = ["active", "look-on", "tidy-on", "notify-permission", "notify-done", "notify-failed"].map((k) => `orca-bot-set-${k}`);
    expect(await browser.execute((list) => list.map((id) => document.getElementById(id)!.getAttribute("aria-checked")), switches)).toEqual(["true", "true", "false", "true", "false", "true"]);
    expect(await textsOf("#orca-bot-body .orca-bot-row-note")).toEqual(["この Mac", "›", "3 ファイル", "Slack、GitHub", "2 人", "4", "1"]);
    await $("#orca-bot-settings-back").click();
    await expect(tab("home")).toBeDisplayed();
    await waitForText("#orca-bot-body", "請求書に返信する");
  });

  it("sends each switch and each choice of the settings to orca_bot_update with only what changed, and reads the panel again", async () => {
    await openSettings();
    const update = await mock("orca_bot_update", null);
    const reads = (await callsOf("orca_bot_panel")).length;
    await $("#orca-bot-set-active").click();
    expect(await updates()).toEqual([{ paused: true }]);
    expect((await callsOf(update))[0]).toEqual({ environment: null, botId: "b1", updates: { paused: true } });
    await browser.waitUntil(async () => (await callsOf("orca_bot_panel")).length > reads, { timeoutMsg: "the panel was not read again" });
    await mock("orca_bot_update", null);
    await $("#orca-bot-set-tidy-on").click();
    expect(await updates()).toEqual([{ tidyUp: { on: true } }]);
    await mock("orca_bot_update", null);
    await $("#orca-bot-set-notify-done").click();
    expect(await updates()).toEqual([{ notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true } }]);
  });

  it("sends the choice of a select as the value Orca takes, and none as null", async () => {
    await openSettings();
    const choices: [string, string, unknown][] = [
      ["orca-bot-set-agent", "antigravity", { agent: "antigravity" }],
      ["orca-bot-set-permission", "accept-edits", { permissionMode: "accept-edits" }],
      ["orca-bot-set-permission", "", { permissionMode: null }],
      ["orca-bot-set-project", "proj_example-api", { projectId: "proj_example-api" }],
      ["orca-bot-set-stale", "14", { itemsStale: 14 }],
      ["orca-bot-set-stale", "never", { itemsStale: "never" }],
      ["orca-bot-set-look-every", "mornings", { lookAround: { every: "mornings" } }],
      ["orca-bot-set-tidy-every", "week", { tidyUp: { every: "week" } }],
    ];
    for (const [id, value, sent] of choices) {
      await mock("orca_bot_update", null);
      await pick(id, value);
      expect(await updates()).toEqual([sent]);
    }
  });

  it("keeps the body of the settings when a read changes only what the settings do not show", async () => {
    await openSettings();
    await browser.execute(() => {
      (document.getElementById("orca-bot-set-agent") as HTMLElement & { kept?: boolean }).kept = true;
      (document.querySelector("#orca-bot-head .orca-bot-head-name") as HTMLElement & { old?: boolean }).old = true;
    });
    const other = answer();
    await mock("orca_bot_update", null);
    await mock("orca_bot_panel", { ...other, lastSay: "請求書を二件片づけました", chats: [{ ...other.chats[0], lastActiveAt: 1_700_000_100_000 }] });
    await $("#orca-bot-set-active").click();
    // The head is drawn again whenever a read changes the panel, and is no part of the settings' body: once its old node is gone the read is drawn.
    await browser.waitUntil(() => browser.execute(() => !(document.querySelector("#orca-bot-head .orca-bot-head-name") as HTMLElement & { old?: boolean } | null)?.old), { timeoutMsg: "the read was not drawn" });
    expect(await browser.execute(() => (document.getElementById("orca-bot-set-agent") as HTMLElement & { kept?: boolean }).kept)).toBe(true);
  });

  it("shows a card when Orca refuses a change, and the choice goes back to what was read", async () => {
    await openSettings();
    await mock("orca_bot_update", rejects("Orca が断りました"));
    await pick("orca-bot-set-permission", "full-access");
    await waitForText(CARD, "Orca が断りました");
    await browser.waitUntil(async () => (await browser.execute(() => (document.getElementById("orca-bot-set-permission") as HTMLSelectElement).value)) === "auto", { timeoutMsg: "the choice stayed" });
  });

  it("opens SOUL.md of the bot's folder workspace in the editor from the soul row", async () => {
    await openSettings();
    const read = await mock("orca_file_read", fileText("# mail-sorter\n", "sig-1", "markdown"));
    await $("#orca-bot-soul").click();
    expect(await waitForCalls(read)).toEqual([{ path: "folder:u1", relative: "SOUL.md", environment: null }]);
    await expect(selectedTab()).toHaveText("SOUL.md");
  });

  it("deletes the bot only after the confirmation, keeping its folder, and reads the list of bots again", async () => {
    await openSettings();
    const del = await mock("orca_bot_delete", null);
    await $("#orca-bot-delete").click();
    await expect($(".pop-confirm")).toBeDisplayed();
    await $(".pop-confirm .text-btn:not(.danger)").click();
    await waitForCount(".pop-confirm", 0);
    expect(await callsOf(del)).toEqual([]);
    await $("#orca-bot-delete").click();
    const list = await mock("orca_bots_list", []);
    await $(".pop-confirm .text-btn.danger").click();
    expect(await waitForCalls(del)).toEqual([{ environment: null, botId: "b1", deleteFolder: false }]);
    await waitForCalls(list);
    await waitForCount(ROWS, 0);
    await expect($("#orca-bot-panel")).not.toBeDisplayed();
  });

  it("shows a card and keeps the bot when the delete fails", async () => {
    await openSettings();
    const del = await mock("orca_bot_delete", rejects("Orca が断りました"));
    await $("#orca-bot-delete").click();
    await $(".pop-confirm .text-btn.danger").click();
    await waitForCalls(del);
    await waitForText(CARD, "Orca が断りました");
    await expect($("#orca-bot-panel")).toBeDisplayed();
    await waitForCount(ROWS, 1);
  });

  const ITEMS = ["名前を変更", "ボットの設定…", "ボットを一時停止", "パスのコピー", "既読マークを付ける", "ボットを削除"];
  const MENU_ITEMS = '.menu button[role="menuitem"]';
  const rightClickBot = (id: string) =>
    browser.execute((botId) => {
      const row = document.querySelector(`#orca-bot-list [data-bot-id="${botId}"]`)!;
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + 10, clientY: r.top + 10 }));
    }, id);
  const menuItem = async (index: number) => (await $$(MENU_ITEMS))[index];
  const openedMenu = async (panel: unknown = answer()) => {
    await pressBot(panel);
    await waitForText("#orca-bot-body", "請求書に返信する");
    await rightClickBot("b1");
    await waitForCount(MENU_ITEMS, ITEMS.length);
  };

  it("shows the items of Orca's own menu on a right click of the row and on the dots of the panel", async () => {
    await openedMenu();
    expect(await textsOf(MENU_ITEMS)).toEqual(ITEMS);
    await $("#orca-bot-more").click();
    await waitForCount(MENU_ITEMS, ITEMS.length);
    expect(await textsOf(MENU_ITEMS)).toEqual(ITEMS);
  });

  it("renames the bot through orca_bot_update with the name that was typed, and reads the list of bots again", async () => {
    await openedMenu();
    const update = await mock("orca_bot_update", null);
    const list = await mock("orca_bots_list", [withFolder()]);
    await (await menuItem(0)).click();
    await expect($("#orca-bot-rename-modal")).toBeDisplayed();
    await expect($("#orca-bot-rename-ok")).toBeDisabled();
    await $("#orca-bot-rename-input").setValue("sorter");
    await $("#orca-bot-rename-ok").click();
    expect(await waitForCalls(update)).toEqual([{ environment: null, botId: "b1", updates: { name: "sorter" } }]);
    await waitForCalls(list);
    await expect($("#orca-bot-rename-modal")).not.toExist();
  });

  it("pauses the bot, and resumes it when the panel says it is paused", async () => {
    await openedMenu();
    const pause = await mock("orca_bot_update", null);
    await (await menuItem(2)).click();
    expect(await waitForCalls(pause)).toEqual([{ environment: null, botId: "b1", updates: { paused: true } }]);
    await openedMenu({ ...answer(), paused: true });
    expect((await textsOf(MENU_ITEMS))[2]).toBe("ボットを再開");
    const resume = await mock("orca_bot_update", null);
    await (await menuItem(2)).click();
    expect(await waitForCalls(resume)).toEqual([{ environment: null, botId: "b1", updates: { paused: false } }]);
  });

  it("copies the absolute path of the bot's folder", async () => {
    await openedMenu();
    await stubClipboard();
    await (await menuItem(3)).click();
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the path was never copied" });
    expect(await copiedTexts()).toEqual([HOME]);
  });

  it("marks the bot's home read through orca_bot_mark_read, and shows a card when Orca refuses", async () => {
    await openedMenu();
    const read = await mock("orca_bot_mark_read", null);
    await (await menuItem(4)).click();
    expect(await waitForCalls(read)).toEqual([{ environment: null, botId: "b1" }]);
    await rightClickBot("b1");
    await waitForCount(MENU_ITEMS, ITEMS.length);
    await mock("orca_bot_mark_read", rejects("Orca が断りました"));
    await (await menuItem(4)).click();
    await waitForText(CARD, "Orca が断りました");
  });

  it("deletes the bot from the menu only after the confirmation, keeping its folder", async () => {
    await openedMenu();
    const del = await mock("orca_bot_delete", null);
    await (await menuItem(5)).click();
    await expect($(".pop-confirm")).toBeDisplayed();
    expect(await callsOf(del)).toEqual([]);
    await mock("orca_bots_list", []);
    await $(".pop-confirm .text-btn.danger").click();
    expect(await waitForCalls(del)).toEqual([{ environment: null, botId: "b1", deleteFolder: false }]);
    await waitForCount(ROWS, 0);
    await expect($("#orca-bot-panel")).not.toBeDisplayed();
  });

  it("opens the bot with its settings shown when the settings are chosen on a row that is not open", async () => {
    await openOrca(withHome(), { orca_bots_list: [withFolder()], orca_terminal_read: ["$"], orca_files_ignored: fileRootIgnored, ...timers({ orcaClock: 600000 }) });
    await waitForCount(ROWS, 1);
    const [open] = await mocks({ orca_bot_open: { path: HOME, projectKey: KEY }, orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" }, orca_bot_panel: answer(), orca_files_list: fileRoot() });
    await rightClickBot("b1");
    await waitForCount(MENU_ITEMS, ITEMS.length);
    await (await menuItem(1)).click();
    expect(await waitForCalls(open)).toEqual([{ environment: null, botId: "b1" }]);
    await waitForText("#orca-bot-body", "設定");
    await expect(tab("home")).not.toBeDisplayed();
  });

  it("shows the settings of the open bot without opening it again", async () => {
    await openedMenu();
    const opens = (await callsOf("orca_bot_open")).length;
    await (await menuItem(1)).click();
    await waitForText("#orca-bot-body", "設定");
    expect(await callsOf("orca_bot_open")).toHaveLength(opens);
  });

  it("passes the saved environment of a bot that its PC made to the menu's commands", async () => {
    await openOrca(undefined, { orca_bots_list: [bot("b7", "reviewer", null, "pc-a")] });
    await waitForCount(ROWS, 1);
    const read = await mock("orca_bot_mark_read", null);
    await rightClickBot("b7");
    await waitForCount(MENU_ITEMS, ITEMS.length);
    await (await menuItem(4)).click();
    expect(await waitForCalls(read)).toEqual([{ environment: "pc-a", botId: "b7" }]);
  });
});
