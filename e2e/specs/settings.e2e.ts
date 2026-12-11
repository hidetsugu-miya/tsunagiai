import type { AiUsageAll } from "../../ts/bindings/AiUsageAll";
import type { NotionAccount } from "../../ts/bindings/NotionAccount";
import type { SentryConnection } from "../../ts/bindings/SentryConnection";
import { account, boot, thread, copiedTexts, logLine, stubClipboard, checked, chooseAppearance, chooseOption, fontSettings, formationConsent, orcaOverview, orcaTerminal, orcaWorktree, chooseTheme, hiddenChannel, claudeKeyReady, claudeLoggedOut, claudeMissing, claudeReady, claudeSettings, connection, count, emitEvent, holds, inbox, mock, mocks, rejects, onceId, release, slackLoad, socketStatus, workspace, terminalThemes, textsOf, timeline, todoData, todoPrompt, todoSettings, waitForCalls, waitForCount, waitForText, weekOfToday, callsOf, CARD, CARDS, waitForLog } from "../support";

type GlobalTab = "google" | "icloud" | "calendar" | "todoist" | "slack" | "notion" | "orca" | "menu" | "font" | "log";
type AiTab = "usage" | "claude" | "antigravity";
type Tab = GlobalTab | AiTab;

const isAiTab = (tab: Tab): tab is AiTab => tab === "usage" || tab === "claude" || tab === "antigravity";

async function openTab(tab: Tab) {
  if (isAiTab(tab)) {
    if (!(await $("#ai-settings-pane").isDisplayed())) await $("#ai-usage-settings-btn").click();
    await $(`#ai-settings-tab-${tab}`).click();
    return;
  }
  await $(`#settings-tab-${tab}`).click();
}

// A-48 (#1763, #1810): the one Claude account that `claudeReady` names, so that its row in the Orca list dock can show the login dot (`loginDot`).
const usageOfClaude: AiUsageAll = {
  claudeAccounts: [{ accountUuid: "u1", email: "claude@example.com", plan: "Max", profiles: ["work"], usedPercent: 42, resetsAt: Math.floor(Date.now() / 1000) + 3 * 24 * 3600, machines: ["my-mac"] }],
  codexAccounts: [],
  antigravity: null,
};
const withUsage = { ai_usage_all: usageOfClaude };
const tile = () => $(".ai-tile");
const loginDot = () => $(".ai-tile .ai-login");

async function openSettings(missingScopes: string[], claude: unknown = claudeMissing, tab: Tab = "google", extra: Record<string, unknown> = {}) {
  await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked(missingScopes), claude_status: claude, ...extra });
  if (isAiTab(tab)) {
    await openTab(tab);
    return;
  }
  await $("#nav-settings").click();
  await expect($("#settings")).toBeDisplayed();
  if (tab !== "google") await openTab(tab);
}

const TABS: [GlobalTab, string][] = [["google", "Google"], ["icloud", "iCloud"], ["calendar", "カレンダー"], ["todoist", "Todo"], ["slack", "Slack"], ["notion", "Notion"], ["orca", "開発"], ["menu", "メニュー"], ["font", "フォント"], ["log", "ログ"]];

const unlinkButton = () => $('button[aria-label="Example Team の接続を解除"]');

describe("settings: Google", () => {
  const meta = () => $("#google-accounts .item-meta");

  it("lists each account with its avatar, state and unread count, and the button to unlink it", async () => {
    await openSettings([]);
    await expect($("#google-accounts .item-name")).toHaveText(account);
    await waitForText("#google-accounts .item-meta", "未読 2");
    await expect($("#google-accounts .status.ok")).toHaveText("ログイン中");
    await expect(meta()).not.toHaveElementClass("warn");
    await expect($("#google-accounts .avatar")).toHaveText("M");
    await expect($("#google-accounts .icon-btn")).toHaveAttribute("aria-label", `${account} の接続を解除`);
    await expect($("#google-accounts .text-btn")).not.toExist();
  });

  it("removes the account after the confirmation, stays on the settings screen when it was the last one, and shows the login screen when switching to mail (#1904)", async () => {
    await openSettings([]);
    const remove = await mock("remove_account", null);
    await $(`button[aria-label="${account} の接続を解除"]`).click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toHaveText(expect.stringContaining(`${account} をつなぎAIから削除します。Gmail のメールは消えません。`));
    await dialog.$("button=キャンセル").click();
    await expect(dialog).not.toBeDisplayed();
    expect(await callsOf("remove_account")).toEqual([]);
    await mock("inbox", { ...inbox(), accounts: [], threads: [], historyIds: {} });
    await mock("icloud_accounts", []);
    await $(`button[aria-label="${account} の接続を解除"]`).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(remove)).toEqual([{ account }]);
    await waitForCalls("inbox");
    await waitForCalls("icloud_accounts");
    await waitForCount("#google-accounts .item", 0);
    await expect($("#settings")).toBeDisplayed();
    await expect($("#login")).not.toBeDisplayed();
    await $("#nav-mail").click();
    await expect($("#login")).toBeDisplayed();
  });

  it("shows a card and keeps the row when the removal fails", async () => {
    await openSettings([]);
    await mock("remove_account", rejects("取り消せません"));
    await $(`button[aria-label="${account} の接続を解除"]`).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("取り消せません"));
    await expect($("#google-accounts .item-name")).toHaveText(account);
    await expect($(`button[aria-label="${account} の接続を解除"]`)).toBeEnabled();
  });

  it("makes the heading and the tabs a place to drag the window by, and the tabs stay pressable", async () => {
    await openSettings([]);
    await expect($("#settings-head")).toHaveAttribute("data-tauri-drag-region", "deep");
    await openTab("calendar");
    await expect($("#settings-tab-calendar")).toHaveAttribute("aria-selected", "true");
  });

  it("warns on an account that needs a login", async () => {
    await boot({ inbox: { ...inbox(), needsLogin: [account] }, slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing });
    await $("#nav-settings").click();
    await waitForText("#google-accounts .item-meta", "再ログインが必要です · 未読");
    await expect($("#google-accounts .status.warn")).toHaveText("要再ログイン");
    await expect(meta()).toHaveElementClass("warn");
    const login = await mock("login", account);
    await $("#google-accounts .item .text-btn").click();
    expect(await waitForCalls(login)).toEqual([{ loginHint: account }]);
  });

  it("shows an empty note with no account", async () => {
    await boot({ inbox: { ...inbox(), accounts: [], threads: [], historyIds: {} }, slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing });
    await $("#nav-settings").click();
    await expect($("#google-accounts .card-empty")).toHaveText("アカウントはまだありません");
  });

  it("calls login with no hint from アカウントを追加", async () => {
    await openSettings([]);
    const login = await mock("login", account);
    await $("#google-add").click();
    expect(await waitForCalls(login)).toEqual([{ loginHint: null }]);
  });
});

describe("settings: calendar", () => {
  const dayButton = (label: string) => $("#calendar-items").$(`button=${label}`);
  const openCalendarSettings = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), calendar_week: weekOfToday(), ...fixtures });
    await $("#nav-settings").click();
    await openTab("calendar");
    await expect($("#calendar-items .item-name")).toHaveText("週の始まり");
  };

  it("lists Sunday to Saturday and marks the saved first day", async () => {
    await openCalendarSettings({ calendar_first_day: 3 });
    expect(await textsOf("#calendar-items .text-btn")).toEqual(["日", "月", "火", "水", "木", "金", "土"]);
    await expect(dayButton("水")).toHaveAttribute("aria-pressed", "true");
    await expect(dayButton("日")).toHaveAttribute("aria-pressed", "false");
    expect(await browser.execute(() => document.querySelector("#icloud-accounts")?.closest(".card")?.nextElementSibling?.contains(document.getElementById("calendar-items")))).toBe(true);
  });

  it("saves the chosen day with set_calendar_first_day, and the next calendar view asks for weeks with it", async () => {
    await openCalendarSettings();
    await expect(dayButton("日")).toHaveAttribute("aria-pressed", "true");
    const save = await mock("set_calendar_first_day", null);
    await dayButton("月").click();
    expect(await waitForCalls(save)).toEqual([{ firstDay: 1 }]);
    await expect(dayButton("月")).toHaveAttribute("aria-pressed", "true");
    await expect(dayButton("日")).toHaveAttribute("aria-pressed", "false");
    const week = await mock("calendar_week", weekOfToday(1));
    await $("#nav-calendar").click();
    const calls = (await waitForCalls(week)) as { firstDay: number; refresh: boolean }[];
    expect(calls.every((c) => c.firstDay === 1)).toBe(true);
    expect(calls.every((c) => !c.refresh)).toBe(true);
  });

  it("ignores another day pressed while a day is being saved", async () => {
    await openCalendarSettings();
    const save = await mock("set_calendar_first_day", holds);
    await dayButton("月").click();
    await waitForCalls(save);
    await dayButton("火").click();
    await release(save, null);
    await expect(dayButton("月")).toHaveAttribute("aria-pressed", "true");
    expect(await callsOf(save)).toEqual([{ firstDay: 1 }]);
  });

  it("keeps the selection and shows the error on a card when the day cannot be saved", async () => {
    await openCalendarSettings();
    await mock("set_calendar_first_day", rejects("保存できません"));
    await dayButton("火").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("保存できません"));
    await expect(dayButton("日")).toHaveAttribute("aria-pressed", "true");
    await expect(dayButton("火")).toHaveAttribute("aria-pressed", "false");
  });
});

describe("settings: Todo", () => {
  const unlinkTodoist = () => $('button[aria-label="Todoist の接続を解除"]');
  const unlinkCustom = () => $('button[aria-label="カスタム API の接続を解除"]');
  const openTodoSettings = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await expect($("#settings")).toBeDisplayed();
    await openTab("todoist");
  };

  it("shows the Todo card between カレンダー and Slack, connected with a button to unlink and no token form", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings({ todoistConnected: true }) });
    await expect($("#settings-panel-todoist h2")).toHaveText("Todo");
    await expect($("#todo-provider-todoist")).toHaveAttribute("aria-pressed", "true");
    await expect($("#todo-provider-custom")).toHaveAttribute("aria-pressed", "false");
    await expect($("#todoist-items .item-name")).toHaveText("Todoist");
    await expect($("#todoist-items .status")).toHaveText("接続済み");
    await expect($("#todoist-items .status")).toHaveElementClass("ok");
    await expect(unlinkTodoist()).toExist();
    await expect($("#todoist-add")).not.toBeDisplayed();
    await expect($("#todoist-custom-add")).not.toBeDisplayed();
    expect(
      await browser.execute(() => {
        const card = document.getElementById("todoist-items")!.closest(".card")!;
        return [card.previousElementSibling!.contains(document.getElementById("calendar-items")), card.nextElementSibling!.contains(document.getElementById("slack-workspaces"))];
      }),
    ).toEqual([true, true]);
  });

  it("says 未接続, with no unlink button and the token form shown, when Todoist is disconnected", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings({ todoistConnected: false }) });
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($("#todoist-items .status")).toHaveElementClass("off");
    await expect($("#todoist-items .item-meta")).toHaveText("");
    await expect($("#todoist-items button")).not.toExist();
    await expect($("#todoist-add")).toBeDisplayed();
    await expect($("#todoist-custom-add")).not.toBeDisplayed();
    await expect($("#todoist-token-input")).toHaveAttribute("type", "password");
  });

  it("opens the setup hint for Todoist and custom API from ?", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings() });
    await $("#todoist-help").click();
    const hint = $('[role="dialog"][aria-label="Todo の接続方法"]');
    await expect(hint).toBeDisplayed();
    const items = await hint.$$("li").map((li) => li.getText());
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("Todoist");
    expect(items[1]).toContain("カスタム API");
    await expect(hint.$(".foot")).toHaveText(expect.stringContaining("OS の資格情報の保管場所"));
  });

  it("saves a valid Todoist token, clears the input at once, marks the card 接続済み, hides the form and updates the Todo count even after countOff", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings(), todoist_load: null });
    await waitForCalls("todoist_load");
    const save = await mock("todoist_save_token", holds);
    const load = await mock("todoist_load", todoData());
    await $("#todoist-token-input").setValue("todoist-secret-token");
    await $("#todoist-add-button").click();
    expect(await waitForCalls(save)).toEqual([{ token: "todoist-secret-token" }]);
    await expect($("#todoist-token-input")).toHaveValue("");
    await expect($("#todoist-token-input")).toBeDisabled();
    await expect($("#todoist-add-button")).toBeDisabled();
    await release(save, null);
    expect(await waitForCalls(load)).toEqual([{ withDone: true }]);
    await expect($("#todoist-items .status")).toHaveText("接続済み");
    await expect($("#todoist-add")).not.toBeDisplayed();
    await waitForText("#nav-todo .nav-count", "1");
  });

  it("disconnects and stays 未接続 with a failure card when Todoist rejects the token", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings(), todoist_load: null });
    await waitForCalls("todoist_load");
    const [save, load, disconnect] = await mocks({
      todoist_save_token: null,
      todoist_load: null,
      todo_disconnect_provider: todoSettings(),
    });
    await $("#todoist-token-input").setValue("bad-token");
    await $("#todoist-add-button").click();
    expect(await waitForCalls(save)).toEqual([{ token: "bad-token" }]);
    expect(await waitForCalls(load)).toEqual([{ withDone: true }]);
    expect(await waitForCalls(disconnect)).toEqual([{ provider: "todoist" }]);
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($("#todoist-add")).toBeDisplayed();
    await expect($(CARD)).toHaveText(expect.stringContaining("トークンを確認できませんでした。もう一度入力してください"));
  });

  it("keeps the saved Todoist token and marks 接続済み with a failure card when todoist_load fails with a network error", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings(), todoist_load: null });
    await waitForCalls("todoist_load");
    const [save, load, disconnect] = await mocks({
      todoist_save_token: null,
      todoist_load: rejects("ネットワークに接続できません"),
      todo_disconnect_provider: todoSettings(),
    });
    await $("#todoist-token-input").setValue("good-token-offline");
    await $("#todoist-add-button").click();
    expect(await waitForCalls(save)).toEqual([{ token: "good-token-offline" }]);
    expect(await waitForCalls(load)).toEqual([{ withDone: true }]);
    await expect($("#todoist-items .status")).toHaveText("接続済み");
    await expect($("#todoist-add")).not.toBeDisplayed();
    await expect($(CARD)).toHaveText(expect.stringContaining("ネットワークに接続できません"));
    expect(await callsOf(disconnect)).toEqual([]);
  });

  it("asks before disconnecting Todoist: キャンセル sends nothing, 解除 calls todo_disconnect_provider, the row becomes 未接続 and the Todo count goes", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings({ todoistConnected: true }), todoist_load: todoData() });
    await waitForText("#nav-todo .nav-count", "1");
    const disconnect = await mock("todo_disconnect_provider", todoSettings());
    await mock("todoist_load", null);

    await unlinkTodoist().click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toBeDisplayed();
    await expect(dialog).toHaveText(expect.stringContaining("Todoist のタスクは残ります"));
    await dialog.$("button=キャンセル").click();
    await expect(dialog).not.toExist();
    expect(await callsOf(disconnect)).toHaveLength(0);

    await unlinkTodoist().click();
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(disconnect)).toEqual([{ provider: "todoist" }]);
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($("#todoist-items button")).not.toExist();
    await expect($("#nav-todo .nav-count")).not.toBeDisplayed();
  });

  it("switches to カスタム API, saves endpoint and API key, shows the endpoint in the status row, and disconnects it", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings({ todoistConnected: true }), todoist_load: todoData() });
    await waitForText("#nav-todo .nav-count", "1");

    const setProvider = await mock("todo_set_provider", todoSettings({ provider: "custom", todoistConnected: true }));
    await $("#todo-provider-custom").click();
    expect(await waitForCalls(setProvider)).toEqual([{ provider: "custom" }]);
    await expect($("#todo-provider-custom")).toHaveAttribute("aria-pressed", "true");
    await expect($("#todo-provider-todoist")).toHaveAttribute("aria-pressed", "false");
    await expect($("#todoist-items .item-name")).toHaveText("カスタム API");
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($("#todoist-custom-add")).toBeDisplayed();
    await expect($("#todoist-add")).not.toBeDisplayed();
    await expect($("#nav-todo .nav-count")).not.toBeDisplayed();
    expect(await browser.execute(() => [document.getElementById("todo-token")!.hidden, document.getElementById("todo-custom-endpoint-input")!.hidden])).toEqual([false, false]);

    const connectedCustom = todoSettings({ provider: "custom", todoistConnected: true, customConnected: true, customEndpoint: "https://todo.example.com/api/v1" });
    const [saveCustom, load] = await mocks({ todo_save_custom: connectedCustom, todoist_load: todoData() });
    await $("#todoist-custom-endpoint-input").setValue("https://todo.example.com/api/v1");
    await $("#todoist-custom-token-input").setValue("custom-api-key");
    await $("#todoist-custom-add-button").click();
    expect(await waitForCalls(saveCustom)).toEqual([{ endpoint: "https://todo.example.com/api/v1", token: "custom-api-key" }]);
    expect(await waitForCalls(load)).toEqual([{ withDone: true }]);
    await expect($("#todoist-custom-token-input")).toHaveValue("");
    await expect($("#todoist-items .status")).toHaveText("接続済み");
    await expect($("#todoist-items .item-meta")).toHaveText("https://todo.example.com/api/v1");
    await expect($("#todoist-custom-add")).not.toBeDisplayed();
    await waitForText("#nav-todo .nav-count", "1");

    const disconnect = await mock("todo_disconnect_provider", todoSettings({ provider: "custom", todoistConnected: true }));
    await unlinkCustom().click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toBeDisplayed();
    await expect(dialog).toHaveText(expect.stringContaining("サーバー側のタスクは残ります"));
    await dialog.$("button=解除").click();
    expect(await waitForCalls(disconnect)).toEqual([{ provider: "custom" }]);
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($("#todoist-custom-add")).toBeDisplayed();
    await expect($("#nav-todo .nav-count")).not.toBeDisplayed();
  });

  it("disconnects custom API when verification rejects credentials, and shows a failure card on invalid endpoint URL", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings({ provider: "custom" }), todoist_load: null });
    await mock("todo_save_custom", rejects("エンドポイント URL が正しくありません"));
    await $("#todoist-custom-endpoint-input").setValue("http://example.com/api");
    await $("#todoist-custom-token-input").setValue("custom-key");
    await $("#todoist-custom-add-button").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("エンドポイント URL が正しくありません"));
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await $("#error-cards .error-card-close").click();
    await expect($(CARD)).not.toExist();

    const saved = todoSettings({ provider: "custom", customConnected: true, customEndpoint: "https://todo.example.com/api/v1" });
    const [saveCustom, load, disconnect] = await mocks({
      todo_save_custom: saved,
      todoist_load: null,
      todo_disconnect_provider: todoSettings({ provider: "custom" }),
    });
    await $("#todoist-custom-endpoint-input").setValue("https://todo.example.com/api/v1");
    await $("#todoist-custom-token-input").setValue("wrong-key");
    await $("#todoist-custom-add-button").click();
    expect(await waitForCalls(saveCustom)).toEqual([{ endpoint: "https://todo.example.com/api/v1", token: "wrong-key" }]);
    expect(await waitForCalls(load)).toEqual([{ withDone: true }]);
    expect(await waitForCalls(disconnect)).toEqual([{ provider: "custom" }]);
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($(CARD)).toHaveText(expect.stringContaining("接続先または API キーを確認できませんでした。もう一度入力してください"));
  });

  it("reloads tasks when switching back to an already-connected provider", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings({ provider: "custom", todoistConnected: true }), todoist_load: null });
    const [setProvider, load] = await mocks({
      todo_set_provider: todoSettings({ provider: "todoist", todoistConnected: true }),
      todoist_load: todoData(),
    });
    await $("#todo-provider-todoist").click();
    expect(await waitForCalls(setProvider)).toEqual([{ provider: "todoist" }]);
    expect(await waitForCalls(load)).toEqual([{ withDone: true }]);
    await expect($("#todoist-items .status")).toHaveText("接続済み");
    await waitForText("#nav-todo .nav-count", "1");
  });

  it("shows the error and keeps the row when the token cannot be removed", async () => {
    await openTodoSettings({ todo_settings_get: todoSettings({ todoistConnected: true }) });
    await mock("todo_disconnect_provider", rejects("資格情報を消せません"));
    await unlinkTodoist().click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("資格情報を消せません"));
    await expect($("#todoist-items .status")).toHaveText("接続済み");
  });
});

describe("settings: Slack", () => {
  it("asks Slack about the tokens only when the Slack tab is shown", async () => {
    await openSettings([]);
    await browser.waitUntil(async () => (await textsOf("#slack-workspaces .status")).join() === "確認中", { timeoutMsg: "the workspace row was not drawn" });
    expect(await callsOf("slack_check")).toHaveLength(0);
    await openTab("slack");
    expect(await waitForCalls("slack_check")).toEqual([{ teamId: "T1" }]);
    await expect($("#slack-workspaces .status")).toHaveText("接続済み");
  });

  it("flags a token without read scopes and lists only the missing ones in the pane", async () => {
    await openSettings(["im:history", "mpim:history"], claudeMissing, "slack");
    const status = $("#slack-workspaces .status");
    await expect(status).toHaveText("権限が不足");
    await status.click();
    const pane = $('.pane[aria-modal="true"]');
    await expect(pane).toBeDisplayed();
    await expect(pane).toHaveText(expect.stringContaining("im:history、mpim:history がありません"));
    const scopes = await $$(".pane .scopes code").map((code) => code.getText());
    expect(scopes).toEqual(["im:history", "mpim:history"]);
    await browser.execute(() => {
      document.querySelector(".pane")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
    });
    await expect(pane).toBeDisplayed();
    await browser.keys("Escape");
    await expect(pane).not.toExist();
    expect(await browser.execute(() => document.getElementById("content")!.inert)).toBe(false);
  });

  it("says which optional scopes the token lacks without calling the workspace short of permission", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([], ["users:read", "files:read"]), claude_status: claudeMissing });
    await $("#nav-settings").click();
    await openTab("slack");
    const status = $("#slack-workspaces .status");
    await expect(status).toHaveText("接続済み");
    await expect(status).toHaveElementClass("ok");
    await expect($("#slack-workspaces .item-meta")).not.toHaveElementClass("warn");
    await expect($("#slack-workspaces .item-meta")).toHaveText(expect.stringContaining("users:read（送信者の名前とアイコン）、files:read（添付画像）はありません"));
    await expect($("#slack-workspaces button.status")).not.toExist();
  });

  it("lists the optional scopes (users:read, files:read, channels:write, groups:write, emoji:read, reactions:write, usergroups:read) with the other scopes in the setup hint", async () => {
    await openSettings([], claudeMissing, "slack");
    await $("#slack-help").click();
    const scopes = await $$('[role="dialog"][aria-label="Slack の接続方法"] .scopes code').map((code) => code.getText());
    expect(scopes).toEqual(["chat:write", "channels:read", "groups:read", "channels:history", "groups:history", "im:history", "mpim:history", "users:read", "files:read", "channels:write", "groups:write", "im:read", "mpim:read", "im:write", "mpim:write", "emoji:read", "reactions:write", "usergroups:read"]);
    const named = await $$('[role="dialog"][aria-label="Slack の接続方法"] code').map((code) => code.getText());
    expect(named.filter((name) => name === "usergroups:read")).toHaveLength(2);
    expect(named.filter((name) => name === "emoji:read")).toHaveLength(2);
    expect(named.filter((name) => name === "reactions:write")).toHaveLength(2);
  });

  it("asks before disconnecting: キャンセル sends nothing, 解除 calls slack_remove_workspace", async () => {
    await openSettings([], claudeMissing, "slack");
    const remove = await mock("slack_remove_workspace", []);
    await expect($("#slack-workspaces .status")).toHaveText("接続済み");

    await unlinkButton().click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toBeDisplayed();
    await dialog.$("button=キャンセル").click();
    await expect(dialog).not.toExist();
    expect(await callsOf(remove)).toHaveLength(0);

    await unlinkButton().click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await waitForCalls(remove);
    expect(await callsOf(remove)).toEqual([{ teamId: "T1" }]);
    await expect($("#slack-workspaces")).toHaveText(expect.stringContaining("ワークスペースはまだありません"));
  });
});

describe("settings: Notion (N-1)", () => {
  const ok: NotionAccount = { workspaceId: "w1", workspaceName: "Example Workspace", userName: "Example User", userEmail: "user@example.com", reconnect: false };
  const lapsed: NotionAccount = { workspaceId: "w2", workspaceName: "Second Space", userName: null, userEmail: "second@example.com", reconnect: true };
  const openNotion = async (list: NotionAccount[]) => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, notion_accounts: list });
    await $("#nav-settings").click();
    await expect($("#settings")).toBeDisplayed();
    await openTab("notion");
    await waitForCalls("notion_accounts");
  };
  const unlinkOf = (name: string) => $(`button[aria-label="${name} の接続を解除"]`);

  it("reads the workspaces only when the tab is shown, and draws each with its name, user, state and unlink", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, notion_accounts: [ok, lapsed] });
    await $("#nav-settings").click();
    expect(await callsOf("notion_accounts")).toHaveLength(0);
    await openTab("notion");
    await waitForCalls("notion_accounts");
    await waitForText("#notion-accounts .item-name", "Second Space");
    expect(await textsOf("#notion-accounts .item-name")).toEqual(["Example Workspace", "Second Space"]);
    expect(await textsOf("#notion-accounts .item-meta")).toEqual(["Example User ・ user@example.com", "second@example.com"]);
    expect(await textsOf("#notion-accounts .status")).toEqual(["使える", "再連携が要る"]);
    await expect($$("#notion-accounts .status")[0]).toHaveElementClass("ok");
    await expect($$("#notion-accounts .status")[1]).toHaveElementClass("warn");
    await expect(unlinkOf("Example Workspace")).toExist();
    await expect(unlinkOf("Second Space")).toExist();
    await expect($$("#notion-accounts .avatar")[0]).toHaveText("EW");
  });

  it("has a header row, the rows and an add row", async () => {
    await openNotion([ok]);
    await expect($("#settings-panel-notion .card-head .logo.notion")).toHaveText("N");
    await expect($("#settings-panel-notion .card-head h2")).toHaveText(expect.stringContaining("Notion"));
    await expect($("#notion-help")).toExist();
    await expect($("#settings-panel-notion .card-add #notion-add")).toHaveText("追加");
  });

  it("says so when no workspace is connected", async () => {
    await openNotion([]);
    await expect($("#notion-accounts .card-empty")).toHaveText("ワークスペースはまだありません");
  });

  it("calls notion_connect from 追加, keeps the button off while the consent is open, and reads the list again", async () => {
    await openNotion([]);
    const connect = await mock("notion_connect", holds);
    await $("#notion-add").click();
    await waitForCalls(connect);
    await expect($("#notion-add")).toBeDisabled();
    await mock("notion_accounts", [ok]);
    await release(connect, ok);
    await waitForText("#notion-accounts .item-name", "Example Workspace");
    await expect($("#notion-add")).toBeEnabled();
  });

  it("lists a second workspace beside the first", async () => {
    await openNotion([ok]);
    const connect = await mock("notion_connect", lapsed);
    await mock("notion_accounts", [ok, lapsed]);
    await $("#notion-add").click();
    expect(await waitForCalls(connect)).toEqual([null]);
    await waitForText("#notion-accounts .item-name", "Second Space");
    expect(await textsOf("#notion-accounts .item-name")).toEqual(["Example Workspace", "Second Space"]);
  });

  it("shows the failure of a connection on a card and leaves the list as it was", async () => {
    await openNotion([ok]);
    await mock("notion_connect", rejects("ログインがタイムアウトしました"));
    await $("#notion-add").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("ログインがタイムアウトしました"));
    expect(await textsOf("#notion-accounts .item-name")).toEqual(["Example Workspace"]);
    await expect($("#notion-add")).toBeEnabled();
  });

  it("asks before unlinking: キャンセル sends nothing, 解除 calls notion_disconnect with the workspace and draws the rest", async () => {
    await openNotion([ok, lapsed]);
    const remove = await mock("notion_disconnect", null);
    await unlinkOf("Example Workspace").click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toBeDisplayed();
    await dialog.$("button=キャンセル").click();
    await expect(dialog).not.toExist();
    expect(await callsOf(remove)).toHaveLength(0);

    await unlinkOf("Example Workspace").click();
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(remove)).toEqual([{ workspaceId: "w1" }]);
    await browser.waitUntil(async () => (await textsOf("#notion-accounts .item-name")).join() === "Second Space", { timeoutMsg: "the unlinked workspace stayed" });
  });

  it("keeps the row and shows the failure on a card when the workspace cannot be unlinked", async () => {
    await openNotion([ok]);
    await mock("notion_disconnect", rejects("取り消せません"));
    await unlinkOf("Example Workspace").click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("取り消せません"));
    expect(await textsOf("#notion-accounts .item-name")).toEqual(["Example Workspace"]);
  });

  it("writes a failed read of the list to the log and draws no row", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, notion_accounts: rejects("読めません") });
    await $("#nav-settings").click();
    await openTab("notion");
    const line = await waitForLog("読めません");
    expect(line).toMatchObject({ level: "error", source: "notion-settings" });
    await expect($("#notion-accounts .item")).not.toExist();
  });

  it("opens the hint with the steps from ?", async () => {
    await openNotion([]);
    await $("#notion-help").click();
    await expect($('[role="dialog"][aria-label="Notion のワークスペースの追加"]')).toBeDisplayed();
  });
});

describe("settings: Slack リアルタイム更新", () => {
  const label = () => $("#slack-socket-items .status");
  const tokenField = () => $("#slack-socket-token");

  it("shows 未登録 for a workspace with no App-Level Token, with no button to delete one", async () => {
    await openSettings([], claudeMissing, "slack");
    await expect($("#slack-socket-items .item-name")).toHaveText("Example Team");
    await expect(label()).toHaveText("未登録");
    await expect(label()).toHaveElementClass("off");
    await expect($("#slack-socket-items .item-meta")).toHaveText("未登録の間は、2 分ごとに読み直します");
    await expect($("#slack-socket-items button")).not.toExist();
    await expect(tokenField()).toHaveAttribute("type", "password");
    expect(await textsOf("#slack-socket-team option")).toEqual(["Example Team"]);
  });

  it("registers a token for the workspace chosen, empties the field, and follows the states Rust sends", async () => {
    await openSettings([], claudeMissing, "slack");
    const set = await mock("slack_app_token_set", [socketStatus("connecting")]);
    await tokenField().setValue("xapp-1-A0123-4567-abcdef");
    await $("#slack-socket-form button").click();
    expect(await waitForCalls(set)).toEqual([{ teamId: "T1", token: "xapp-1-A0123-4567-abcdef" }]);
    await expect(label()).toHaveText("接続中");
    await expect(tokenField()).toHaveValue("");

    await emitEvent("slack-socket-status", socketStatus("connected"));
    await browser.waitUntil(async () => (await label().getText()) === "つながっている", { timeoutMsg: "the state did not follow the event" });
    await expect(label()).toHaveElementClass("ok");
    await expect($("#slack-socket-items .item-meta")).toHaveText("新着をすぐに一覧へ出します。読み直しは 5 分ごとです");

    await emitEvent("slack-socket-status", socketStatus("reconnecting"));
    await browser.waitUntil(async () => (await label().getText()) === "つなぎ直し中", { timeoutMsg: "the state did not follow the event" });
    await expect(label()).toHaveElementClass("warn");
  });

  it("shows the state a connection had before the page listened", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, slack_socket_status: [socketStatus("connected")] });
    await $("#nav-settings").click();
    await openTab("slack");
    await expect(label()).toHaveText("つながっている");
  });

  it("shows why a token was refused, and stays 未登録", async () => {
    await openSettings([], claudeMissing, "slack");
    await mock("slack_app_token_set", rejects("App-Level Token は xapp- で始まります"));
    await tokenField().setValue("xoxp-1-2-3");
    await $("#slack-socket-form button").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("App-Level Token は xapp- で始まります"));
    await expect(label()).toHaveText("未登録");
    await expect(tokenField()).toHaveValue("");
  });

  it("asks before deleting a token: キャンセル sends nothing, 解除 calls slack_app_token_remove", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, slack_socket_status: [socketStatus("connected")] });
    await $("#nav-settings").click();
    await openTab("slack");
    const gone = await mock("slack_app_token_remove", []);
    await expect(label()).toHaveText("つながっている");
    const unlink = () => $('button[aria-label="Example Team の App-Level Token を削除"]');

    await unlink().click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toBeDisplayed();
    await dialog.$("button=キャンセル").click();
    await expect(dialog).not.toExist();
    expect(await callsOf(gone)).toHaveLength(0);

    await unlink().click();
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(gone)).toEqual([{ teamId: "T1" }]);
    await expect(label()).toHaveText("未登録");
    await expect(unlink()).not.toExist();
  });

  it("lists the events to subscribe to and the scope of the token in the setup hint", async () => {
    await openSettings([], claudeMissing, "slack");
    await $("#slack-socket-help").click();
    const hint = $('[role="dialog"][aria-label="リアルタイム更新の設定方法"]');
    await expect(hint).toBeDisplayed();
    expect(await hint.$$("code").map((code) => code.getText())).toEqual(["message.channels", "message.groups", "message.im", "message.mpim", "connections:write", "xapp-"]);
  });
});

describe("settings: Slack の Sentry", () => {
  const second = { ...workspace, teamId: "T2", team: "Second Team" };
  const two = { workspaces: [workspace, second] };
  const kept = (teamId: string, tail: string): SentryConnection => ({ teamId, tail });
  const names = () => textsOf("#sentry-items .item-name");
  const tokenField = () => $("#sentry-token");
  const addButton = () => $("#sentry-form button");
  const unlink = (team: string) => $(`button[aria-label="${team} の Sentry のトークンを削除"]`);
  const openSentry = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("slack");
  };

  it("shows the card after the others of the tab, with the workspace to add and a password field, and no row for none", async () => {
    await openSentry();
    await expect($("#sentry-items .card-empty")).toHaveText("接続はまだありません");
    await expect($("#sentry-items .item")).not.toExist();
    expect(await textsOf("#sentry-team option")).toEqual(["Example Team"]);
    await expect(tokenField()).toHaveAttribute("type", "password");
    await expect(tokenField()).toHaveAttribute("placeholder", "Personal Token");
    await expect($("#settings-panel-slack .card:last-child .card-head h2")).toHaveText(expect.stringContaining("Sentry"));
    await expect($("#settings-panel-slack .card:last-child #sentry-items")).toExist();
  });

  it("lists the workspaces that have a token with the tail of it, and offers the others to add", async () => {
    await openSentry({ slack_load: two, sentry_connections: [kept("T2", "a3f9")] });
    await browser.waitUntil(async () => (await names()).join() === "Second Team", { timeoutMsg: "the row of the connection was not drawn" });
    await expect($("#sentry-items .item-meta")).toHaveText("…a3f9");
    await expect($("#sentry-items .status")).toHaveText("接続済み");
    await expect($("#sentry-items .status")).toHaveElementClass("ok");
    expect(await textsOf("#sentry-team option")).toEqual(["Example Team"]);
  });

  it("saves the token for the workspace chosen, empties the field and draws the row Rust answers", async () => {
    await openSentry({ slack_load: two });
    const save = await mock("sentry_save", [kept("T2", "9z8y")]);
    await chooseOption("sentry-team", "T2");
    await tokenField().setValue("sntryu_0123456789z8y");
    await addButton().click();
    expect(await waitForCalls(save)).toEqual([{ teamId: "T2", token: "sntryu_0123456789z8y" }]);
    await expect(tokenField()).toHaveValue("");
    await browser.waitUntil(async () => (await names()).join() === "Second Team", { timeoutMsg: "the row was not drawn" });
    await expect($("#sentry-items .item-meta")).toHaveText("…9z8y");
    expect(await textsOf("#sentry-team option")).toEqual(["Example Team"]);
  });

  it("turns the add row off when every workspace has a token", async () => {
    await openSentry({ sentry_connections: [kept("T1", "a3f9")] });
    await browser.waitUntil(async () => (await names()).join() === "Example Team", { timeoutMsg: "the row was not drawn" });
    await expect(tokenField()).toBeDisabled();
    await expect(addButton()).toBeDisabled();
    await expect($("#sentry-team")).toBeDisabled();
  });

  it("shows why the token was refused on a card, draws no row, and empties the field", async () => {
    await openSentry();
    await mock("sentry_save", rejects("トークンが正しくありません"));
    await tokenField().setValue("sntryu_wrong");
    await addButton().click();
    await expect($(CARD)).toHaveText(expect.stringContaining("トークンが正しくありません"));
    await expect($("#sentry-items .item")).not.toExist();
    await expect(tokenField()).toHaveValue("");
  });

  it("asks before deleting: キャンセル sends nothing, 解除 calls sentry_delete and draws what Rust answers", async () => {
    await openSentry({ sentry_connections: [kept("T1", "a3f9")] });
    const gone = await mock("sentry_delete", []);
    await expect(unlink("Example Team")).toExist();

    await unlink("Example Team").click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toBeDisplayed();
    await dialog.$("button=キャンセル").click();
    await expect(dialog).not.toExist();
    expect(await callsOf(gone)).toHaveLength(0);

    await unlink("Example Team").click();
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(gone)).toEqual([{ teamId: "T1" }]);
    await expect($("#sentry-items .item")).not.toExist();
    expect(await textsOf("#sentry-team option")).toEqual(["Example Team"]);
  });

  it("keeps the row and shows the failure on a card when the token cannot be deleted", async () => {
    await openSentry({ sentry_connections: [kept("T1", "a3f9")] });
    await mock("sentry_delete", rejects("資格情報の削除に失敗"));
    await expect(unlink("Example Team")).toExist();
    await unlink("Example Team").click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("資格情報の削除に失敗"));
    expect(await names()).toEqual(["Example Team"]);
  });

  it("takes the row off when its Slack workspace is disconnected", async () => {
    await openSentry({ sentry_connections: [kept("T1", "a3f9")] });
    await expect(unlink("Example Team")).toExist();
    await mock("slack_remove_workspace", []);
    await unlinkButton().click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await expect($("#sentry-items .item")).not.toExist();
    await expect($("#sentry-items .card-empty")).toHaveText("ワークスペースはまだありません");
    expect(await textsOf("#sentry-team option")).toEqual([]);
  });

  it("writes a failed read of the connections to the log and draws no row", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, sentry_connections: rejects("読めません") });
    await $("#nav-settings").click();
    await openTab("slack");
    const line = await waitForLog("読めません");
    expect(line).toMatchObject({ level: "error", source: "sentry-settings" });
    await expect($("#sentry-items .item")).not.toExist();
  });

  it("lists the scopes and the page of the token in the setup hint", async () => {
    await openSentry();
    await $("#sentry-help").click();
    const hint = $('[role="dialog"][aria-label="Sentry の設定方法"]');
    await expect(hint).toBeDisplayed();
    const named = await hint.$$("code").map((code) => code.getText());
    for (const scope of ["event:write", "org:read", "member:read", "team:read", "project:read"]) expect(named).toContain(scope);
    await expect(hint.$("a")).toHaveAttribute("href", "https://sentry.io/settings/account/api/auth-tokens/");
  });
});

describe("settings: Claude", () => {
  const row = (n: number) => $(`#claude-items .item:nth-child(${n})`);

  for (const [state, status, meta, label] of [
    ["ready", claudeReady, "claude@example.com ・ Max プラン ・ Claude Code 2.0.0", "ログイン中"],
    ["loggedOut", claudeLoggedOut, "ログインしていません", "未ログイン"],
    ["missing", claudeMissing, "Claude Code が見つかりません", "未導入"],
  ] as const) {
    it(`shows the subscription row first, with its ${state} state`, async () => {
      await openSettings([], status, "claude");
      await expect(row(1).$(".item-name")).toHaveText("サブスクリプション");
      await expect(row(1).$(".item-meta")).toHaveText(expect.stringContaining(meta));
      await expect(row(1).$(".status")).toHaveText(label);
    });
  }

  it("keeps the 4 cards of the Claude tab in one tab panel: connection, model and effort, prompt, Orca accounts", async () => {
    await openSettings([], claudeReady, "claude");
    await expect($("#settings-panel-claude")).toHaveAttribute("role", "tabpanel");
    expect(await textsOf("#settings-panel-claude > .card .card-head h2")).toEqual(["Claude", "モデルと effort", "プロンプト", "Orca のアカウント"]);
    await expect($("#settings-panel-claude > .card:nth-child(1) #claude-items")).toExist();
    await expect($("#settings-panel-claude > .card:nth-child(2) #claude-models")).toExist();
    await expect($("#settings-panel-claude > .card:nth-child(3) #claude-prompt")).toExist();
    await expect($("#settings-panel-claude > .card:nth-child(4) #orca-accounts-items")).toExist();
    await expect($("#claude-recheck")).toBeDisplayed();
    await expect($("#claude-help")).toBeDisplayed();
  });

  it("loads the per-PC AI usage launchd switches on AI settings usage tab show, toggles local and remote PCs with ai_usage_launchd_set and refreshes ai_usage_all, and reverts on failure", async () => {
    await boot({
      inbox: inbox(),
      slack_load: slackLoad,
      slack_check: checked([]),
      claude_status: claudeReady,
      ai_usage_launchd_list: [
        { environment: null, name: "my-mac", enabled: true, error: null },
        { environment: "PC 1", name: "PC 1", enabled: false, error: null },
        { environment: "PC 2", name: "PC 2", enabled: false, error: "接続できません" },
      ],
    });
    expect(await callsOf("ai_usage_launchd_list")).toEqual([]);
    await openTab("usage");
    await waitForCalls("ai_usage_launchd_list");
    expect(await textsOf("#ai-usage-launchd-list .item-name")).toEqual(["my-mac", "PC 1", "PC 2"]);
    expect(await textsOf("#ai-usage-launchd-list .item-meta.warn")).toEqual(["接続できません"]);

    const localSw = $('#ai-usage-launchd-list button.switch[data-ai-usage-env="local"]');
    const remoteSw = $('#ai-usage-launchd-list button.switch[data-ai-usage-env="remote:PC 1"]');
    const errSw = $('#ai-usage-launchd-list button.switch[data-ai-usage-env="remote:PC 2"]');
    await expect(localSw).toHaveAttribute("role", "switch");
    await expect(localSw).toHaveAttribute("aria-checked", "true");
    await expect(localSw).toBeEnabled();
    await expect(remoteSw).toHaveAttribute("aria-checked", "false");
    await expect(remoteSw).toBeEnabled();
    await expect(errSw).toHaveAttribute("aria-checked", "false");
    await expect(errSw).toBeDisabled();

    const set = await mock("ai_usage_launchd_set", holds);
    const usage = await mock("ai_usage_all", { claudeAccounts: [], codexAccounts: [], antigravity: null });
    await localSw.click();
    expect(await waitForCalls(set)).toEqual([{ environment: null, enabled: false }]);
    await expect(localSw).toBeDisabled();
    await expect(localSw).toHaveAttribute("aria-checked", "false");
    await release(set, false);
    await expect(localSw).toBeEnabled();
    await expect(localSw).toHaveAttribute("aria-checked", "false");
    await waitForCalls(usage);

    const setRemote = await mock("ai_usage_launchd_set", true);
    const usage2 = await mock("ai_usage_all", { claudeAccounts: [], codexAccounts: [], antigravity: null });
    await remoteSw.click();
    expect(await waitForCalls(setRemote)).toEqual([{ environment: "PC 1", enabled: true }]);
    await expect(remoteSw).toHaveAttribute("aria-checked", "true");
    await waitForCalls(usage2);

    const failSet = await mock("ai_usage_launchd_set", rejects("launchctl に失敗しました"));
    await localSw.click();
    expect(await waitForCalls(failSet)).toEqual([{ environment: null, enabled: true }]);
    await expect(localSw).toBeEnabled();
    await expect(localSw).toHaveAttribute("aria-checked", "false");
    await expect($(CARD)).toHaveText(expect.stringContaining("launchctl に失敗しました"));
  });

  it("lists the subscription and the API key as 2 radio rows, the method in use checked, and no key form while no row asks for it", async () => {
    await openSettings([], claudeReady, "claude");
    await expect($("#claude-items")).toHaveAttribute("role", "radiogroup");
    expect(await count("#claude-items .item")).toBe(2);
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
    await expect(row(2).$('input[type="radio"]')).not.toBeSelected();
    await expect(row(2).$(".item-name")).toHaveText("API キー");
    await expect(row(2).$(".item-meta")).toHaveText("呼び出しごとに課金されます");
    await expect(row(2).$(".status")).toHaveText("未登録");
    await expect($("#claude-key")).not.toBeDisplayed();
  });

  it("asks only claude_status at start, and claude_connection once the Claude tab is first shown", async () => {
    await openSettings([], claudeReady);
    expect(await callsOf("claude_status")).toHaveLength(1);
    expect(await callsOf("claude_connection")).toEqual([]);
    await openTab("claude");
    await expect(row(1).$(".status")).toHaveText("ログイン中");
    expect(await callsOf("claude_connection")).toHaveLength(1);
    await openTab("slack");
    await openTab("claude");
    expect(await callsOf("claude_connection")).toHaveLength(1);
    expect(await callsOf("claude_status")).toHaveLength(1);
  });

  it("redraws the rows and the usable state with one claude_connection when the check ↻ is pressed", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeReady, ...withUsage });
    await $("#nav-orca").click();
    await expect(loginDot()).toBeDisplayed();
    await $("#nav-settings").click();
    await openTab("claude");
    await waitForCalls("claude_connection");
    const status = await mock("claude_status", claudeReady);
    const card = await mock("claude_connection", connection("subscription", claudeLoggedOut, { state: "none" }));
    await $("#claude-recheck").click();
    await waitForCalls(card);
    await expect(row(1).$(".status")).toHaveText("未ログイン");
    await $("#nav-orca").click();
    await expect(tile()).toBeDisplayed();
    await expect(loginDot()).not.toExist();
    expect(await callsOf(card)).toHaveLength(1);
    expect(await callsOf(status)).toEqual([]);
  });

  it("keeps the model selects and the prompt row as they were when only the connection is redrawn", async () => {
    await openSettings([], claudeReady, "claude");
    await waitForCount("#claude-models select", 4);
    await browser.waitUntil(async () => (await textsOf("#claude-prompt .status"))[0] !== "確認中");
    const marks = () => browser.execute(() => {
      const w = window as unknown as { __marks__?: Element[] };
      const now = [document.querySelector("#claude-models select"), document.querySelector("#claude-prompt .item")] as Element[];
      w.__marks__ ??= now;
      return now.every((e, i) => e === w.__marks__![i]);
    });
    expect(await marks()).toBe(true);
    const card = await mock("claude_connection", connection("subscription", claudeLoggedOut, { state: "none" }));
    await $("#claude-recheck").click();
    await waitForCalls(card);
    await expect(row(1).$(".status")).toHaveText("未ログイン");
    expect(await marks()).toBe(true);
  });

  it("shows Claude as failed when claude_status fails at start", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: rejects("状態を読めません"), claude_connection: connection("subscription", claudeMissing, { state: "none" }), ...withUsage });
    await $("#nav-orca").click();
    await expect(tile()).toBeDisplayed();
    await expect(loginDot()).not.toExist();
  });
});

// A-63: the Claude accounts that the Orca of each machine holds.
describe("settings: Claude accounts of Orca (A-63)", () => {
  const view = (ids: string[], activeAccountId: string | null = null, reachable = true) => ({
    reachable,
    accounts: ids.map((id) => ({ id, email: `${id}@example.com` })),
    activeAccountId,
  });
  const rows = "#orca-accounts-items .item";

  async function openWith(extra: Record<string, unknown>) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeReady, ...extra });
  }

  it("reads this Mac and each saved environment when the Claude tab is shown, and not before", async () => {
    await openWith({ formation_consents: [formationConsent("box"), formationConsent("mac-studio")], orca_account_list: view(["a1"], "a1") });
    await $("#ai-usage-settings-btn").click();
    await expect($("#ai-settings-pane")).toBeDisplayed();
    expect(await callsOf("orca_account_list")).toEqual([]);
    await $("#ai-settings-tab-claude").click();
    expect(await waitForCalls("orca_account_list", 3)).toEqual([{ environment: null }, { environment: "box" }, { environment: "mac-studio" }]);
    expect(await textsOf(`${rows} .item-name`)).toEqual(["この Mac", "box", "mac-studio"]);
  });

  it("shows 選択中 with the registered accounts and システムの既定, 未接続 and 未登録 by the answer of each machine", async () => {
    await openWith({ formation_consents: [formationConsent("box"), formationConsent("mac-studio")] });
    const list = await mock("orca_account_list", holds);
    await $("#ai-usage-settings-btn").click();
    await $("#ai-settings-tab-claude").click();
    await waitForCalls(list, 3);
    expect(await textsOf(`${rows} .status`)).toEqual(["確認中", "確認中", "確認中"]);
    await release(list, view(["a1", "a2"], "a1"));
    await release(list, view([], null, false));
    await release(list, view([]));
    await waitForText(`${rows} .status`, "未登録");
    expect(await textsOf(`${rows} .item-name`)).toEqual(["この Mac", "box", "mac-studio"]);
    expect(await textsOf(`${rows} .status`)).toEqual(["選択中", "未接続", "未登録"]);
    expect(await textsOf(`${rows} .status.ok`)).toEqual(["選択中"]);
    expect(await textsOf(`${rows} .status.off`)).toEqual(["未接続"]);
    expect(await textsOf(`${rows} .status.warn`)).toEqual(["未登録"]);
    expect(await textsOf("#orca-accounts-items select option")).toEqual(["a1@example.com", "a2@example.com", "システムの既定"]);
    await expect($("#orca-account-select-0")).toHaveValue("a1");
    expect(await count("#orca-accounts-items select")).toBe(1);
  });

  it("selects システムの既定 while no account is active, and shows the message of a machine that failed as 未接続", async () => {
    await openWith({ formation_consents: [formationConsent("box")] });
    const list = await mock("orca_account_list", holds);
    await $("#ai-usage-settings-btn").click();
    await $("#ai-settings-tab-claude").click();
    await waitForCalls(list, 2);
    await release(list, view(["a1"]));
    await release(list, rejects("Orca が起動していません"));
    await waitForText(`${rows} .status`, "未接続");
    await expect($("#orca-account-select-0")).toHaveValue("system");
    expect(await textsOf(`${rows} .item-meta.warn`)).toEqual(["Orca が起動していません"]);
  });

  it("calls orca_account_select with the machine and the account chosen, and shows the list it answers", async () => {
    await openWith({ formation_consents: [formationConsent("box")], orca_account_list: view(["a1", "a2"], "a1") });
    await $("#ai-usage-settings-btn").click();
    await $("#ai-settings-tab-claude").click();
    await waitForCalls("orca_account_list", 2);
    const select = await mock("orca_account_select", view(["a1", "a2"], "a2"));
    await chooseOption("orca-account-select-0", "a2");
    expect(await waitForCalls(select)).toEqual([{ environment: null, account: "a2" }]);
    await expect($("#orca-account-select-0")).toHaveValue("a2");
    await mock(select, view(["a1", "a2"]));
    await chooseOption("orca-account-select-1", "system");
    expect(await waitForCalls(select)).toEqual([{ environment: "box", account: "system" }]);
    await expect($("#orca-account-select-1")).toHaveValue("system");
  });

  it("keeps the chosen account of the list and shows a card when the select fails, and waits while it runs", async () => {
    await openWith({ orca_account_list: view(["a1", "a2"], "a1") });
    await $("#ai-usage-settings-btn").click();
    await $("#ai-settings-tab-claude").click();
    await waitForCalls("orca_account_list");
    const select = await mock("orca_account_select", holds);
    await chooseOption("orca-account-select-0", "a2");
    await waitForCalls(select);
    await expect($("#orca-account-select-0")).toBeDisabled();
    await release(select, rejects("選べません"));
    await waitForText(CARD, "選べません");
    await expect($("#orca-account-select-0")).toBeEnabled();
    await expect($("#orca-account-select-0")).toHaveValue("a1");
  });

  it("reads every machine again with ↻", async () => {
    await openWith({ formation_consents: [formationConsent("box")], orca_account_list: view([]) });
    await $("#ai-usage-settings-btn").click();
    await $("#ai-settings-tab-claude").click();
    await waitForCalls("orca_account_list", 2);
    await waitForCount(`${rows} .status.warn`, 2);
    expect(await textsOf(`${rows} .status.warn`)).toEqual(["未登録", "未登録"]);
    const list = await mock("orca_account_list", view(["a1"], "a1"));
    await $("#orca-accounts-reload").click();
    expect(await waitForCalls(list, 2)).toEqual([{ environment: null }, { environment: "box" }]);
    await waitForText(`${rows} .status`, "選択中");
    expect(await textsOf(`${rows} .status`)).toEqual(["選択中", "選択中"]);
  });

  it("puts 追加 on the rows of a registered or an unregistered machine, and not on 確認中 or 未接続", async () => {
    await openWith({ formation_consents: [formationConsent("box"), formationConsent("mac-studio")] });
    const list = await mock("orca_account_list", holds);
    await $("#ai-usage-settings-btn").click();
    await $("#ai-settings-tab-claude").click();
    await waitForCalls(list, 3);
    expect(await count(`${rows} .text-btn`)).toBe(0);
    await release(list, view(["a1"], "a1"));
    await release(list, view([], null, false));
    await release(list, view([]));
    await waitForText(`${rows} .status`, "未登録");
    expect(await textsOf(`${rows} .text-btn`)).toEqual(["追加", "追加"]);
    await expect($("#orca-account-add-0")).toExist();
    await expect($("#orca-account-add-1")).not.toExist();
    await expect($("#orca-account-add-2")).toExist();
  });

  it("opens a pop-out terminal in the first project of this Mac's Orca and sends the login command, in this order", async () => {
    const handle = "term_login";
    const overview = orcaOverview([], [orcaWorktree("example-app", "main")], { terminals: [orcaTerminal("example-app", "zsh", { handle })] });
    await openWith({ orca_account_list: view([]), orca_overview: overview });
    await $("#ai-usage-settings-btn").click();
    await $("#ai-settings-tab-claude").click();
    await waitForCalls("orca_account_list");
    const [create, popout, input] = await mocks({ orca_terminal_create: holds, orca_popout_open: holds, orca_terminal_input: holds });
    await $("#orca-account-add-0").click();
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", environment: null }]);
    expect(await callsOf(popout)).toEqual([]);
    expect(await callsOf(input)).toEqual([]);
    await release(create, { paneKey: null, handle });
    expect(await waitForCalls(popout)).toMatchObject([{ tab: { tab: `orca:${handle}`, project: "proj_example-app", environment: null, content: { kind: "terminal", handle, path: "/work/example-app" } } }]);
    expect(await callsOf(input)).toEqual([]);
    await release(popout, "tab-1");
    expect(await waitForCalls(input)).toEqual([{ handle, text: "orca account add --agent claude\r" }]);
    await release(input, null);
    expect(await count(CARD)).toBe(0);
  });

  it("shows a card and opens no terminal when the Orca of the machine lists no project", async () => {
    await openWith({ orca_account_list: view([]) });
    await $("#ai-usage-settings-btn").click();
    await $("#ai-settings-tab-claude").click();
    await waitForCalls("orca_account_list");
    const [create, popout, input] = await mocks({ orca_terminal_create: { paneKey: null, handle: "term_login" }, orca_popout_open: "tab-1", orca_terminal_input: null });
    await $("#orca-account-add-0").click();
    await waitForText(CARD, "Orca の一覧にプロジェクトがありません");
    expect(await callsOf(create)).toEqual([]);
    expect(await callsOf(popout)).toEqual([]);
    expect(await callsOf(input)).toEqual([]);
  });
});

describe("settings: Claude API key", () => {
  const row = (n: number) => $(`#claude-items .item:nth-child(${n})`);
  const radio = (n: number) => row(n).$('input[type="radio"]');
  const key = "sk-ant-api03-example";
  const keyReady = { state: "ready", workspaceId: "wrkspc_01" } as const;
  async function withKey(method: "subscription" | "apiKey", apiKey: Parameters<typeof connection>[2] = keyReady) {
    const usable = method === "apiKey" ? claudeKeyReady : claudeReady;
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: usable, claude_connection: connection(method, claudeReady, apiKey), ...withUsage });
    await $("#nav-settings").click();
    await openTab("claude");
  }
  const types = (text: string) => browser.execute((t) => {
    const input = document.getElementById("claude-key-input") as HTMLInputElement;
    input.value = t;
  }, text);

  it("shows the stored key with its workspace and the billing note, and the buttons that paste it again and delete it", async () => {
    await withKey("subscription");
    await expect(row(2).$(".item-meta")).toHaveText("ワークスペース wrkspc_01 ・ 呼び出しごとに課金されます");
    await expect(row(2).$(".status")).toHaveText("確認済み");
    await expect(row(2).$(".text-btn")).toHaveText("貼り直す");
    await expect(row(2).$('button[aria-label="API キーの接続を解除"]')).toBeDisplayed();
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
  });

  it("shows the API key row as in use with no email in the usable state", async () => {
    await withKey("apiKey");
    await expect(row(2).$('input[type="radio"]')).toBeSelected();
    await expect(row(1).$('input[type="radio"]')).not.toBeSelected();
    await expect(row(1).$(".status")).toHaveText("ログイン中");
    await $("#nav-orca").click();
    await expect(tile()).toBeDisplayed();
    await expect(loginDot()).not.toExist();
  });

  it("tells a key Anthropic refuses from one it could not ask about, and keeps the buttons", async () => {
    await withKey("apiKey", { state: "rejected", message: "キーが使えません。Console で確かめて、貼り直してください" });
    await expect(row(2).$(".status")).toHaveText("使えません");
    await expect(row(2).$(".item-meta")).toHaveElementClass("warn");
    await expect(row(2).$(".text-btn")).toBeDisplayed();
    await withKey("apiKey", { state: "unverified", message: "キーを確認できません: Anthropic に接続できません" });
    await expect(row(2).$(".status")).toHaveText("確認できません");
    await expect(row(2).$(".item-meta")).toHaveText(expect.stringContaining("Anthropic に接続できません"));
  });

  it("only opens the key field when the radio of the API key row is pressed with no key stored: no method change, no logout", async () => {
    await openSettings([], claudeReady, "claude");
    await mock("claude_method_set", null);
    await mock("claude_key_save", { logoutError: null });
    await radio(2).click();
    await expect($("#claude-key")).toBeDisplayed();
    await expect($("#claude-key-input")).toHaveAttribute("type", "password");
    await expect($("#claude-key-input")).toBeFocused();
    expect(await callsOf("claude_method_set")).toEqual([]);
    expect(await callsOf("claude_key_save")).toEqual([]);
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
    await expect(radio(2)).not.toBeSelected();
  });

  it("only opens the key field when the radio of a refused key is pressed: no method change, no logout", async () => {
    await withKey("subscription", { state: "rejected", message: "キーが使えません。Console で確かめて、貼り直してください" });
    await mock("claude_method_set", null);
    await radio(2).click();
    await expect($("#claude-key")).toBeDisplayed();
    await expect($("#claude-key-input")).toBeFocused();
    expect(await callsOf("claude_method_set")).toEqual([]);
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
    await expect(radio(2)).not.toBeSelected();
  });

  it("does not switch when the text of a row is clicked or double-clicked, nor when an arrow key is pressed on a radio", async () => {
    await withKey("subscription");
    await mock("claude_method_set", null);
    await mock("claude_key_delete", null);
    await row(2).$(".item-name").click();
    await row(2).$(".item-name").doubleClick();
    await row(2).$(".item-meta").doubleClick();
    await radio(1).click();
    await browser.keys("ArrowDown");
    await browser.pause(300);
    expect(await callsOf("claude_method_set")).toEqual([]);
    expect(await callsOf("claude_key_delete")).toEqual([]);
    await expect(radio(1)).toBeSelected();
    await expect(radio(2)).not.toBeSelected();
  });

  it("disables the radios, the row buttons and ↻ while a change of the method is on its way", async () => {
    await withKey("subscription");
    const set = await mock("claude_method_set", holds);
    await mock("claude_connection", connection("apiKey", claudeLoggedOut, keyReady));
    await radio(2).click();
    await waitForCalls(set);
    await expect(radio(1)).toBeDisabled();
    await expect(radio(2)).toBeDisabled();
    await expect(row(2).$(".text-btn")).toBeDisabled();
    await expect(row(2).$('button[aria-label="API キーの接続を解除"]')).toBeDisabled();
    await expect($("#claude-recheck")).toBeDisabled();
    await release(set, null);
    await expect(radio(1)).not.toBeDisabled();
    await expect(radio(2)).not.toBeDisabled();
    await expect(row(2).$(".text-btn")).not.toBeDisabled();
    await expect($("#claude-recheck")).not.toBeDisabled();
  });

  it("disables ↻ and the key field's button while the states are being read", async () => {
    await openSettings([], claudeReady, "claude");
    await radio(2).click();
    await expect($("#claude-key")).toBeDisplayed();
    await expect($("#claude-key button")).not.toBeDisabled();
    const card = await mock("claude_connection", holds);
    await $("#claude-recheck").click();
    await waitForCalls(card);
    await expect($("#claude-recheck")).toBeDisabled();
    await expect($("#claude-key button")).toBeDisabled();
    await release(card, connection("subscription", claudeReady, { state: "none" }));
    await expect($("#claude-recheck")).not.toBeDisabled();
    await expect($("#claude-key button")).not.toBeDisabled();
  });

  it("shows one failed row with the error and no radio when claude_connection itself fails, and nothing can be pressed", async () => {
    await withKey("subscription");
    await mock("claude_method_set", null);
    const card = await mock("claude_connection", rejects("接続の確認に失敗しました"));
    await $("#claude-recheck").click();
    await waitForCalls(card);
    await waitForLog("接続の確認に失敗しました");
    expect(await count("#claude-items .item")).toBe(1);
    expect(await count('#claude-items input[type="radio"]')).toBe(0);
    await expect(row(1).$(".status")).toHaveText("確認できません");
    await expect(row(1).$(".item-meta")).toHaveText(expect.stringContaining("接続の確認に失敗しました"));
    await row(1).click();
    expect(await callsOf("claude_method_set")).toEqual([]);
    await $("#nav-orca").click();
    await expect(tile()).toBeDisplayed();
    await expect(loginDot()).not.toExist();
  });

  it("registers the key with claude_key_save, empties the field as soon as it is read, and shows the key in use after the states are asked again", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeReady, ...withUsage });
    await $("#nav-orca").click();
    await expect(loginDot()).toBeDisplayed();
    await $("#nav-settings").click();
    await openTab("claude");
    await radio(2).click();
    const save = await mock("claude_key_save", { logoutError: null });
    const card = await mock("claude_connection", connection("apiKey", claudeLoggedOut, keyReady));
    await types(`  ${key}  `);
    await $("#claude-key button").click();
    expect(await waitForCalls(save)).toEqual([{ key: `  ${key}  `, switch: true }]);
    await waitForCalls(card);
    await expect($("#claude-key-input")).toHaveValue("");
    await expect($("#claude-key")).not.toBeDisplayed();
    await expect(row(2).$('input[type="radio"]')).toBeSelected();
    await expect(row(2).$(".status")).toHaveText("確認済み");
    await expect(row(1).$(".status")).toHaveText("未ログイン");
    await $("#nav-orca").click();
    await expect(tile()).toBeDisplayed();
    await expect(loginDot()).not.toExist();
  });

  it("refuses a key that is not usable: the error is shown, the field is emptied and stays open, and the states stay as they were", async () => {
    await openSettings([], claudeReady, "claude", withUsage);
    await radio(2).click();
    await mock("claude_key_save", rejects("Admin キー（sk-ant-admin…）は使えません。通常の API キーを貼ってください"));
    await types("sk-ant-admin01-example");
    await $("#claude-key button").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("Admin キー"));
    await expect($("#claude-key-input")).toHaveValue("");
    await expect($("#claude-key")).toBeDisplayed();
    await expect(row(2).$(".status")).toHaveText("未登録");
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
    await $("#nav-orca").click();
    await expect(loginDot()).toBeDisplayed();
  });

  it("closes the key field when the key was kept but Claude Code could not be logged out, and shows that text as the error", async () => {
    await openSettings([], claudeReady, "claude");
    await radio(2).click();
    await mock("claude_key_save", { logoutError: "Claude Code のログアウトを確認できませんでした。ターミナルで claude auth logout を実行してください" });
    await mock("claude_connection", connection("apiKey", claudeReady, keyReady));
    await types(key);
    await $("#claude-key button").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("claude auth logout"));
    await expect($("#claude-key")).not.toBeDisplayed();
    await expect(row(2).$('input[type="radio"]')).toBeSelected();
  });

  it("ignores a second send while the first is on its way, and keeps the typed key", async () => {
    await openSettings([], claudeReady, "claude");
    await radio(2).click();
    const save = await mock("claude_key_save", holds);
    await mock("claude_connection", connection("apiKey", claudeLoggedOut, keyReady));
    await types(key);
    await $("#claude-key button").click();
    await waitForCalls(save);
    await expect($("#claude-key button")).toBeDisabled();
    await types("sk-ant-api03-second");
    await browser.execute(
      (id) => {
        if (!window.__e2e_once__(id)) return;
        (document.getElementById("claude-key") as HTMLFormElement).requestSubmit();
      },
      onceId(),
    );
    await expect($("#claude-key-input")).toHaveValue("sk-ant-api03-second");
    expect(await callsOf(save)).toHaveLength(1);
    await release(save, { logoutError: null });
    await expect($("#claude-key")).not.toBeDisplayed();
  });

  it("pastes the key again with 貼り直す: only the key is sent to be replaced (switch false), the method stays and the field closes", async () => {
    await withKey("subscription");
    await row(2).$(".text-btn").click();
    const [save, method] = await mocks({
      claude_key_save: { logoutError: null },
      claude_method_set: null,
      claude_connection: connection("subscription", claudeReady, { state: "ready", workspaceId: "wrkspc_02" }),
    });
    await types(key);
    await $("#claude-key button").click();
    expect(await waitForCalls(save)).toEqual([{ key, switch: false }]);
    await expect($("#claude-key")).not.toBeDisplayed();
    await expect($("#claude-key-input")).toHaveValue("");
    await expect(row(2).$(".item-meta")).toHaveText(expect.stringContaining("wrkspc_02"));
    await expect(radio(1)).toBeSelected();
    expect(await callsOf(method)).toEqual([]);
  });

  it("closes the field of 貼り直す and shows the logout that could not be confirmed, while the key is in use", async () => {
    await withKey("apiKey");
    await row(2).$(".text-btn").click();
    await mock("claude_key_save", { logoutError: "Claude Code のログアウトを確認できませんでした。ターミナルで claude auth logout を実行してください" });
    await mock("claude_connection", connection("apiKey", claudeReady, keyReady));
    await types(key);
    await $("#claude-key button").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("claude auth logout"));
    await expect($("#claude-key")).not.toBeDisplayed();
    await expect(radio(2)).toBeSelected();
  });

  it("sends switch true when the field was opened by the radio of a refused key, and false when it was opened by 貼り直す", async () => {
    await withKey("subscription", { state: "rejected", message: "キーが使えません。Console で確かめて、貼り直してください" });
    const save = await mock("claude_key_save", rejects("このキーは使えません。Console で確かめて、貼り直してください"));
    await radio(2).click();
    await types(key);
    await $("#claude-key button").click();
    expect(await waitForCalls(save)).toEqual([{ key, switch: true }]);
    await row(2).$(".text-btn").click();
    await row(2).$(".text-btn").click();
    await expect($("#claude-key")).toBeDisplayed();
    await types(key);
    await $("#claude-key button").click();
    expect(await waitForCalls(save, 2)).toEqual([{ key, switch: true }, { key, switch: false }]);
  });

  it("switches to the stored key with claude_method_set when its radio is pressed", async () => {
    await withKey("subscription");
    const set = await mock("claude_method_set", null);
    await mock("claude_connection", connection("apiKey", claudeLoggedOut, keyReady));
    await radio(2).click();
    expect(await waitForCalls(set)).toEqual([{ method: "apiKey" }]);
    await expect(row(2).$('input[type="radio"]')).toBeSelected();
    await expect(row(1).$(".status")).toHaveText("未ログイン");
    await expect($("#claude-key")).not.toBeDisplayed();
  });

  it("shows the error and leaves the method as it was when the switch fails", async () => {
    await withKey("subscription");
    await mock("claude_method_set", rejects("資格情報の読み取りに失敗: x"));
    await radio(2).click();
    await expect($(CARD)).toHaveText(expect.stringContaining("資格情報の読み取りに失敗"));
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
  });

  it("goes back to the subscription with claude_method_set, and keeps the key", async () => {
    await withKey("apiKey");
    const [set] = await mocks({
      claude_method_set: null,
      claude_key_delete: null,
      claude_connection: connection("subscription", claudeReady, keyReady),
    });
    await radio(1).click();
    expect(await waitForCalls(set)).toEqual([{ method: "subscription" }]);
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
    await expect(row(2).$(".status")).toHaveText("確認済み");
    expect(await callsOf("claude_key_delete")).toEqual([]);
  });

  it("calls nothing when the radio of the method in use is pressed", async () => {
    await withKey("subscription");
    await mock("claude_method_set", null);
    await radio(1).click();
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
    expect(await callsOf("claude_method_set")).toEqual([]);
  });

  it("opens the key field with 貼り直す without calling anything, and closes it with the same button", async () => {
    await withKey("subscription");
    await mock("claude_method_set", null);
    await row(2).$(".text-btn").click();
    await expect($("#claude-key")).toBeDisplayed();
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
    expect(await callsOf("claude_method_set")).toEqual([]);
    await row(2).$(".text-btn").click();
    await expect($("#claude-key")).not.toBeDisplayed();
  });

  it("deletes the key with claude_key_delete only after the confirmation, and shows it as not registered", async () => {
    await withKey("apiKey");
    const del = await mock("claude_key_delete", null);
    await mock("claude_connection", connection("subscription", claudeLoggedOut, { state: "none" }));
    await row(2).$('button[aria-label="API キーの接続を解除"]').click();
    await expect($('[role="alertdialog"]')).toHaveText(expect.stringContaining("Claude Code はログアウトされたまま"));
    expect(await callsOf("claude_key_delete")).toEqual([]);
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(del)).toEqual([null]);
    await expect(row(2).$(".status")).toHaveText("未登録");
    await expect(row(1).$('input[type="radio"]')).toBeSelected();
    await expect(row(1).$(".status")).toHaveText("未ログイン");
    await $("#nav-orca").click();
    await expect(tile()).toBeDisplayed();
    await expect(loginDot()).not.toExist();
  });

  it("deletes nothing when the confirmation is cancelled", async () => {
    await withKey("subscription");
    await mock("claude_key_delete", null);
    await row(2).$('button[aria-label="API キーの接続を解除"]').click();
    await $('[role="alertdialog"]').$("button=キャンセル").click();
    expect(await callsOf("claude_key_delete")).toEqual([]);
    await expect(row(2).$(".status")).toHaveText("確認済み");
  });

  it("says in the ? hint how to get a key and that switching logs Claude Code out", async () => {
    await openSettings([], claudeReady, "claude");
    await $("#claude-help").click();
    const hint = $('[role="dialog"][aria-label="Claude の使い方"]');
    await expect(hint).toHaveText(expect.stringContaining("Console"));
    await expect(hint).toHaveText(expect.stringContaining("ワークスペースに限定したキー"));
    await expect(hint).toHaveText(expect.stringContaining("資格情報の保管場所"));
    await expect(hint).toHaveText(expect.stringContaining("Claude Code はログアウトされる"));
  });

  it("shows the account of the tile as not in use in its popup while the key is in use", async () => {
    await withKey("apiKey");
    await $("#nav-orca").click();
    await tile().click();
    const popup = $("#account-popup");
    await expect(popup).toHaveText(expect.stringContaining("claude@example.com"));
    await expect(popup.$(".status")).toHaveText("未使用");
  });

  it("puts the login dot on no tile while the key is refused", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: { state: "failed", message: "キーが使えません" }, claude_connection: connection("apiKey", claudeReady, { state: "rejected", message: "キーが使えません" }), ...withUsage });
    await $("#nav-orca").click();
    await expect(tile()).toBeDisplayed();
    await expect(loginDot()).not.toExist();
  });
});

describe("settings: Claude model and effort", () => {
  type Purpose = keyof typeof claudeSettings;
  const PURPOSES: [Purpose, string, string][] = [
    ["slackSummary", "Slack の要約", "Slack のメッセージから Todo を作るとき"],
    ["mailSummary", "メールの要約", "メール詳細の AI 要約"],
  ];
  const selectOf = (purpose: Purpose, kind: "model" | "effort") => $(`#claude-models select[data-purpose="${purpose}"][data-kind="${kind}"]`);
  // Value, then `change`: the real WebView's select popup is not driven.
  const choose = (purpose: Purpose, kind: "model" | "effort", value: string) =>
    browser.execute(
      (id, p, k, v) => {
        if (!window.__e2e_once__(id)) return;
        const select = document.querySelector<HTMLSelectElement>(`#claude-models select[data-purpose="${p}"][data-kind="${k}"]`)!;
        select.value = v;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      },
      onceId(),
      purpose,
      kind,
      value,
    );
  const optionTexts = (select: ChainablePromiseElement) => select.$$("option").map((o) => o.getText());
  const drawnSelects = () => browser.execute(() => document.querySelectorAll("#claude-models select").length);

  for (const [state, status] of [["ready", claudeReady], ["loggedOut", claudeLoggedOut], ["missing", claudeMissing]] as const) {
    it(`has its own card with the defaults selected for the two purposes, while Claude is ${state}`, async () => {
      await openSettings([], status, "claude");
      await expect($("#claude-models")).toBeDisplayed();
      await expect($("#claude-prompt .item-name")).toHaveText("Todo の要約プロンプト");
      expect(await drawnSelects()).toBe(4);
      for (const [purpose] of PURPOSES) {
        await expect(selectOf(purpose, "model")).toHaveValue("sonnet");
        await expect(selectOf(purpose, "effort")).toHaveValue("medium");
      }
    });
  }

  it("names the two purposes in order, each with where it is used, and labels its selects", async () => {
    await openSettings([], claudeReady, "claude");
    const whos = await textsOf("#claude-models .model-grid .who");
    expect(whos).toEqual(PURPOSES.map(([, name, meta]) => `${name}${meta}`));
    for (const [purpose, name] of PURPOSES) {
      await expect(selectOf(purpose, "model")).toHaveAttribute("aria-label", `${name}のモデル`);
      await expect(selectOf(purpose, "effort")).toHaveAttribute("aria-label", `${name}の effort`);
    }
  });

  it("offers the three models and the five efforts for each purpose, with no Fable and no default marks", async () => {
    await openSettings([], claudeReady, "claude");
    for (const [purpose] of PURPOSES) {
      expect(await optionTexts(selectOf(purpose, "model"))).toEqual(["Haiku", "Sonnet", "Opus"]);
      expect(await optionTexts(selectOf(purpose, "effort"))).toEqual(["low", "medium", "high", "xhigh", "max"]);
    }
  });

  it("heads the columns 用途, モデル and effort, and says once that the default is Sonnet and medium", async () => {
    await openSettings([], claudeReady, "claude");
    expect(await textsOf("#claude-models .model-grid .th")).toEqual(["用途", "モデル", "effort"]);
    await expect($("#claude-models .model-note")).toHaveText("次の呼び出しから使います。デフォルトは Sonnet と medium");
  });

  it("does not wrap the description of a purpose onto a second line", async () => {
    await openSettings([], claudeReady, "claude");
    const wrapped = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#claude-models .model-grid .who .item-meta")].map((e) => e.getBoundingClientRect().height > 20),
    );
    expect(wrapped).toEqual([false, false]);
  });

  it("shows the saved model and effort of each purpose", async () => {
    await boot({
      inbox: inbox(),
      slack_load: slackLoad,
      slack_check: checked([]),
      claude_model_settings: {
        slackSummary: { model: "opus", effort: "xhigh" },
        mailSummary: { model: "haiku", effort: "low" },
      },
    });
    await $("#nav-settings").click();
    await openTab("claude");
    await expect(selectOf("slackSummary", "model")).toHaveValue("opus");
    await expect(selectOf("slackSummary", "effort")).toHaveValue("xhigh");
    await expect(selectOf("mailSummary", "model")).toHaveValue("haiku");
    await expect(selectOf("mailSummary", "effort")).toHaveValue("low");
  });

  for (const [purpose, name] of PURPOSES) {
    it(`saves ${name} with claude_model_settings_save: a model alone without an effort, and an effort with its model, and leaves the other purposes alone`, async () => {
      await openSettings([], claudeReady, "claude");
      const save = await mock("claude_model_settings_save", { ...claudeSettings, [purpose]: { model: "opus", effort: "medium" } });
      await choose(purpose, "model", "opus");
      expect(await waitForCalls(save)).toEqual([{ purpose, model: "opus" }]);
      await expect(selectOf(purpose, "model")).toHaveValue("opus");
      const saveEffort = await mock("claude_model_settings_save", { ...claudeSettings, [purpose]: { model: "opus", effort: "max" } });
      await choose(purpose, "effort", "max");
      expect(await waitForCalls(saveEffort)).toEqual([{ purpose, model: "opus", effort: "max" }]);
      await expect(selectOf(purpose, "effort")).toHaveValue("max");
      for (const [other] of PURPOSES.filter(([p]) => p !== purpose)) {
        await expect(selectOf(other, "model")).toHaveValue("sonnet");
        await expect(selectOf(other, "effort")).toHaveValue("medium");
      }
    });
  }

  it("draws the effort Rust saved for the model after a change of the model", async () => {
    await openSettings([], claudeReady, "claude");
    for (const [model, effort] of [["sonnet", "high"], ["opus", "medium"], ["haiku", "medium"]] as const) {
      const save = await mock("claude_model_settings_save", { ...claudeSettings, mailSummary: { model, effort } });
      await choose("mailSummary", "model", model);
      expect(await waitForCalls(save)).toEqual([{ purpose: "mailSummary", model }]);
      await expect(selectOf("mailSummary", "model")).toHaveValue(model);
      await expect(selectOf("mailSummary", "effort")).toHaveValue(effort);
      await expect(selectOf("mailSummary", "effort")).toHaveAttribute("data-effort", effort);
    }
  });

  it("puts the selection back and shows the error when it cannot be saved", async () => {
    await openSettings([], claudeReady, "claude");
    await mock("claude_model_settings_save", rejects("モデルが不正です: x"));
    await choose("mailSummary", "model", "haiku");
    await expect($(CARD)).toHaveText(expect.stringContaining("モデルが不正です"));
    await expect(selectOf("mailSummary", "model")).toHaveValue("sonnet");
  });

  it("writes the error to the log, with no card and no selects, when the settings cannot be read", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]) });
    await mock("claude_model_settings", rejects("設定を読めません"));
    await $("#nav-settings").click();
    await openTab("claude");
    await waitForLog("設定を読めません");
    await expect($("#claude-prompt .item-name")).toHaveText("Todo の要約プロンプト");
    expect(await drawnSelects()).toBe(0);
  });

  it("disables every select while a save is on its way", async () => {
    await openSettings([], claudeReady, "claude");
    const save = await mock("claude_model_settings_save", holds);
    await choose("slackSummary", "model", "opus");
    await waitForCalls(save);
    for (const [purpose] of PURPOSES) {
      await expect(selectOf(purpose, "model")).toBeDisabled();
      await expect(selectOf(purpose, "effort")).toBeDisabled();
    }
    await release(save, { ...claudeSettings, slackSummary: { model: "opus", effort: "medium" } });
    await expect(selectOf("slackSummary", "model")).toBeEnabled();
    await expect(selectOf("slackSummary", "model")).toHaveValue("opus");
  });

  describe("effort colors", () => {
    const background = (purpose: Purpose) => selectOf(purpose, "effort").getCSSProperty("background-color");
    const colorOf = (purpose: Purpose) => selectOf(purpose, "effort").getCSSProperty("color");

    it("marks each effort select with its value in data-effort, and follows a change, a save and a failed save", async () => {
      await boot({
        inbox: inbox(),
        slack_load: slackLoad,
        slack_check: checked([]),
        claude_model_settings: {
          slackSummary: { model: "sonnet", effort: "low" },
          mailSummary: { model: "sonnet", effort: "medium" },
        },
      });
      await $("#nav-settings").click();
      await openTab("claude");
      await expect(selectOf("slackSummary", "effort")).toHaveAttribute("data-effort", "low");
      await expect(selectOf("mailSummary", "effort")).toHaveAttribute("data-effort", "medium");
      await expect(selectOf("slackSummary", "model")).not.toHaveAttribute("data-effort");
      const save = await mock("claude_model_settings_save", holds);
      await choose("slackSummary", "effort", "max");
      await waitForCalls(save);
      await expect(selectOf("slackSummary", "effort")).toHaveAttribute("data-effort", "max");
      await release(save, { ...claudeSettings, slackSummary: { model: "sonnet", effort: "max" } });
      await expect(selectOf("slackSummary", "effort")).toHaveAttribute("data-effort", "max");
      await mock("claude_model_settings_save", rejects("effort が不正です"));
      await choose("slackSummary", "effort", "low");
      await expect($(CARD)).toHaveText(expect.stringContaining("effort が不正です"));
      await expect(selectOf("slackSummary", "effort")).toHaveValue("max");
      await expect(selectOf("slackSummary", "effort")).toHaveAttribute("data-effort", "max");
    });

    it("gives each effort its own colors: the same background and text for equal values, and different ones for different values", async () => {
      await boot({
        inbox: inbox(),
        slack_load: slackLoad,
        slack_check: checked([]),
        claude_model_settings: {
          slackSummary: { model: "sonnet", effort: "low" },
          mailSummary: { model: "sonnet", effort: "medium" },
        },
      });
      await $("#nav-settings").click();
      await openTab("claude");
      const seen = new Set<string>();
      for (const [purpose] of PURPOSES) {
        const bg = (await background(purpose)).value;
        const fg = (await colorOf(purpose)).value;
        expect(bg).not.toBe(fg);
        seen.add(`${bg}/${fg}`);
      }
      expect(seen.size).toBe(2);
      const save = await mock("claude_model_settings_save", { ...claudeSettings, mailSummary: { model: "sonnet", effort: "xhigh" } });
      await choose("mailSummary", "effort", "xhigh");
      await waitForCalls(save);
      seen.add(`${(await background("mailSummary")).value}/${(await colorOf("mailSummary")).value}`);
      expect(seen.size).toBe(3);
    });
  });

  it("says in the ? hint that each of the two Claude calls has its own setting", async () => {
    await openSettings([], claudeReady, "claude");
    await $("#claude-help").click();
    await expect($('[role="dialog"][aria-label="Claude の使い方"] .foot')).toHaveText(
      expect.stringContaining("Slack の要約、メールの要約のそれぞれに選べます"),
    );
  });
});

describe("settings: Todo prompt", () => {
  const row = () => $("#claude-prompt .item");

  for (const [state, status] of [["ready", claudeReady], ["loggedOut", claudeLoggedOut], ["missing", claudeMissing]] as const) {
    it(`has its row in the prompt card while Claude is ${state}`, async () => {
      await openSettings([], status, "claude");
      await expect(row().$(".item-name")).toHaveText("Todo の要約プロンプト");
      await expect(row().$(".status")).toHaveText("デフォルト");
      await expect(row().$(".status")).toHaveElementClass("off");
      await expect(row().$(".text-btn")).toHaveText("確認・編集");
    });
  }

  it("says 編集済み when the instructions were edited", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeReady, claude_todo_prompt: { ...todoPrompt, body: "My body", edited: true } });
    await $("#nav-settings").click();
    await openTab("claude");
    await expect(row().$(".status")).toHaveText("編集済み");
    await expect(row().$(".status")).toHaveElementClass("ok");
  });

  it("opens the prompt screen with 確認・編集 and shows the saved instructions there", async () => {
    await openSettings([], claudeReady, "claude");
    await expect($("#claude-items .item:nth-child(1) .item-meta")).toHaveText(expect.stringContaining("claude@example.com"));
    await expect(row().$(".status")).toHaveText("デフォルト");
    await row().$(".text-btn").click();
    await expect($("#prompt")).toBeDisplayed();
    await expect($("#settings")).not.toBeDisplayed();
    await expect($("#prompt-body")).toHaveValue(todoPrompt.body);
  });
});

describe("settings: the PCs with the server of a saved environment (the Orca tab)", () => {
  async function openOrcaTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("orca");
    await expect($("#settings-panel-orca")).toBeDisplayed();
  }

  const names = () => textsOf("#formation-consent-items .item-name");
  const revokeButton = (environment: string) => $(`#formation-consent-items button[aria-label="${environment} の同意を取り消す"]`);

  it("says that no PC has the server when none was agreed, and reads the consents once the tab is shown", async () => {
    await openOrcaTab();
    await expect($("#formation-consent-items .card-empty")).toHaveText("サーバーを置いた PC はありません");
    expect(await callsOf("formation_consents")).toEqual([null]);
    expect(await callsOf("formation_consent_revoke")).toEqual([]);
  });

  it("lists each PC with the version of its server, its state and a button that takes the consent back", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box", "0.83.0"), formationConsent("mac-studio", "0.84.0")] });
    await browser.waitUntil(async () => (await names()).length === 2);
    expect(await names()).toEqual(["box", "mac-studio"]);
    expect(await textsOf("#formation-consent-items .item-meta")).toEqual(["tsunagiai-mcp 0.83.0", "tsunagiai-mcp 0.84.0"]);
    expect(await textsOf("#formation-consent-items .status")).toEqual(["置き済み", "置き済み"]);
    expect(await textsOf("#formation-consent-items .text-btn")).toEqual(["取り消す", "取り消す"]);
    await expect($("#formation-consent-help")).toHaveAttribute("aria-label", "サーバーを置いた PC の説明");
  });

  it("takes the consent of that PC back with the environment's name, and draws the consents that are left", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box"), formationConsent("mac-studio")] });
    await browser.waitUntil(async () => (await names()).length === 2);
    const revoke = await mock("formation_consent_revoke", [formationConsent("mac-studio")]);
    await revokeButton("box").click();
    expect(await waitForCalls(revoke)).toEqual([{ environment: "box" }]);
    await browser.waitUntil(async () => (await names()).join() === "mac-studio");
    await expect($(CARDS)).not.toExist();
  });

  it("keeps the button off while the PC is being cleared, and draws nothing new until the answer", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box")] });
    await browser.waitUntil(async () => (await names()).length === 1);
    const revoke = await mock("formation_consent_revoke", holds);
    await revokeButton("box").click();
    await waitForCalls(revoke);
    await expect(revokeButton("box")).toBeDisabled();
    await release(revoke, []);
    await expect($("#formation-consent-items .card-empty")).toHaveText("サーバーを置いた PC はありません");
    expect(await callsOf(revoke)).toHaveLength(1);
  });

  it("shows the words of a refusal on a card, and keeps the PC listed with its button on", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("mac-studio")] });
    await browser.waitUntil(async () => (await names()).length === 1);
    const reason = "環境「mac-studio」のサーバーを止められません";
    await mock("formation_consent_revoke", rejects(reason));
    await revokeButton("mac-studio").click();
    await expect($(CARD)).toHaveText(reason);
    expect(await names()).toEqual(["mac-studio"]);
    await expect(revokeButton("mac-studio")).toBeEnabled();
  });

  it("writes the words to the log, with no card, when the consents cannot be read", async () => {
    await openOrcaTab({ formation_consents: rejects("formation-remote.json を読めません") });
    await waitForLog("formation-remote.json を読めません");
  });

  const mailSwitch = (environment: string) => $(`#formation-consent-items button.switch[data-formation-mail="${environment}"]`);

  it("draws the mail switch of each PC as it is saved, off by default, named for the PC", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box"), { ...formationConsent("mac-studio"), mail: true }] });
    await browser.waitUntil(async () => (await names()).length === 2);
    expect(await textsOf("#formation-consent-items .formation-mail-label")).toEqual(["メールを読ませる", "メールを読ませる"]);
    await expect(mailSwitch("box")).toHaveAttribute("role", "switch");
    await expect(mailSwitch("box")).toHaveAttribute("aria-label", "box にメールを読ませる");
    await expect(mailSwitch("box")).toHaveAttribute("aria-checked", "false");
    await expect(mailSwitch("mac-studio")).toHaveAttribute("aria-checked", "true");
    expect(await callsOf("formation_mail_set")).toEqual([]);
  });

  it("saves the mail switch with the environment and the new value, keeps it off while saving, and draws the list that comes back", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box"), formationConsent("mac-studio")] });
    await browser.waitUntil(async () => (await names()).length === 2);
    const set = await mock("formation_mail_set", holds);
    await mailSwitch("mac-studio").click();
    expect(await waitForCalls(set)).toEqual([{ environment: "mac-studio", enabled: true }]);
    await expect(mailSwitch("mac-studio")).toBeDisabled();
    await expect(mailSwitch("mac-studio")).toHaveAttribute("aria-checked", "true");
    await expect(mailSwitch("box")).toHaveAttribute("aria-checked", "false");
    await release(set, [formationConsent("box"), { ...formationConsent("mac-studio"), mail: true }]);
    await expect(mailSwitch("mac-studio")).toBeEnabled();
    await expect(mailSwitch("mac-studio")).toHaveAttribute("aria-checked", "true");
    await expect(mailSwitch("box")).toHaveAttribute("aria-checked", "false");
    await expect($(CARDS)).not.toExist();
    const off = await mock("formation_mail_set", [formationConsent("box"), formationConsent("mac-studio")]);
    await mailSwitch("mac-studio").click();
    expect(await waitForCalls(off)).toEqual([{ environment: "mac-studio", enabled: false }]);
    await expect(mailSwitch("mac-studio")).toHaveAttribute("aria-checked", "false");
  });

  it("shows the words of a failed save of the mail switch on a card, and puts the switch back", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box")] });
    await browser.waitUntil(async () => (await names()).length === 1);
    const reason = "メールの許可を保存できません";
    const set = await mock("formation_mail_set", rejects(reason));
    await mailSwitch("box").click();
    expect(await waitForCalls(set)).toEqual([{ environment: "box", enabled: true }]);
    await expect($(CARD)).toHaveText(expect.stringContaining(reason));
    await expect(mailSwitch("box")).toBeEnabled();
    await expect(mailSwitch("box")).toHaveAttribute("aria-checked", "false");
  });

  const addButton = () => $("#formation-consent-add");
  const menuNames = () => textsOf('.menu button[role="menuitem"]');
  const dialog = () => $(".formation-consent-pop");

  it("lists the saved environments that have no consent under the add button, after reading them from Orca", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box")], orca_destination: orcaOverview([], [], { environments: ["box", "mac-studio", "studio-2"] }) });
    await browser.waitUntil(async () => (await names()).length === 1);
    await expect(addButton()).toHaveText("追加");
    expect(await callsOf("orca_destination")).toEqual([]);
    await addButton().click();
    expect(await waitForCalls("orca_destination")).toEqual([{ environment: null, force: true }]);
    await browser.waitUntil(async () => (await menuNames()).length === 2);
    expect(await menuNames()).toEqual(["mac-studio", "studio-2"]);
  });

  it("opens the dialog of the consent for the environment picked, and draws the PC in the card once the owner agreed", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box")], orca_destination: orcaOverview([], [], { environments: ["box", "mac-studio"] }) });
    await browser.waitUntil(async () => (await names()).length === 1);
    const consent = await mock("formation_consent", formationConsent("mac-studio", "0.85.0"));
    await addButton().click();
    await browser.waitUntil(async () => (await menuNames()).length === 1);
    await $('.menu button[role="menuitem"]').click();
    await expect(dialog()).toBeDisplayed();
    await expect(dialog().$("h3")).toHaveText("「mac-studio」に tsunagiai-mcp を置きますか？");
    expect(await callsOf(consent)).toEqual([]);
    await mock("formation_consents", [formationConsent("box"), formationConsent("mac-studio", "0.85.0")]);
    await dialog().$("button.primary").click();
    expect(await waitForCalls(consent)).toEqual([{ environment: "mac-studio" }]);
    await browser.waitUntil(async () => (await names()).join() === "box,mac-studio");
    expect(await textsOf("#formation-consent-items .item-meta")).toEqual(["tsunagiai-mcp 1.2.3", "tsunagiai-mcp 0.85.0"]);
    await expect(dialog()).not.toExist();
    await expect(addButton()).toBeEnabled();
  });

  it("agrees to nothing when the owner declines the dialog", async () => {
    await openOrcaTab({ orca_destination: orcaOverview([], [], { environments: ["mac-studio"] }) });
    const consent = await mock("formation_consent", formationConsent("mac-studio"));
    await addButton().click();
    await browser.waitUntil(async () => (await menuNames()).length === 1);
    await $('.menu button[role="menuitem"]').click();
    await expect(dialog()).toBeDisplayed();
    await dialog().$("button=やめる").click();
    await expect(dialog()).not.toExist();
    expect(await callsOf(consent)).toEqual([]);
    expect(await names()).toEqual([]);
    await expect(addButton()).toBeEnabled();
  });

  it("opens no menu and turns the button off when every saved environment has its consent, or Orca has none", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box")], orca_destination: orcaOverview([], [], { environments: ["box"] }) });
    await browser.waitUntil(async () => (await names()).length === 1);
    await addButton().click();
    await waitForCalls("orca_destination");
    await expect(addButton()).toBeDisabled();
    await expect($(".menu")).not.toExist();
  });

  it("turns the add button on again when the tab is shown again, after it was turned off for want of an environment", async () => {
    await openOrcaTab({ formation_consents: [formationConsent("box")], orca_destination: orcaOverview([], [], { environments: ["box"] }) });
    await browser.waitUntil(async () => (await names()).length === 1);
    await addButton().click();
    await waitForCalls("orca_destination");
    await expect(addButton()).toBeDisabled();
    await $("#settings-tab-google").click();
    await openTab("orca");
    await expect(addButton()).toBeEnabled();
  });

  it("shows the words of a failed read of the environments on a card and opens no menu", async () => {
    await openOrcaTab({ orca_destination: orcaOverview([], [], { state: "failed", message: "orca environment list が失敗しました" }) });
    await addButton().click();
    await expect($(CARD)).toHaveText("orca environment list が失敗しました");
    await expect($(".menu")).not.toExist();
    await expect(addButton()).toBeEnabled();
  });
});

describe("settings: the 開発 tab (the tab `orca`) has no card of the target (A-6)", () => {
  it("has the cards of the terminal colors, the editor, the PCs with the server and this machine's Orca, and none of the target", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing });
    await $("#nav-settings").click();
    await openTab("orca");
    await expect($("#settings-panel-orca")).toBeDisplayed();
    expect(await textsOf("#settings-panel-orca > .card h2")).toEqual(["ターミナルの配色", "エディタ", "サーバーを置いた PC", "このマシンの Orca"]);
    expect(await count("#orca-target-items, #orca-target-help")).toBe(0);
  });
});

describe("settings: the pairing of this machine's Orca (the 開発 tab, A-12)", () => {
  async function openPairing(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("orca");
    await waitForCalls("orca_pairing_status");
  }
  const LINK = "orca://pair?code=example";

  it("reads whether a pairing is kept each time the tab is shown, and asks Orca nothing", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, orca_pairing_status: { paired: true } });
    await $("#nav-settings").click();
    await openTab("orca");
    await waitForCalls("orca_pairing_status");
    await expect($("#orca-pairing-items .status.ok")).toHaveText("ペアリング済み");
    await $("#settings-tab-google").click();
    await openTab("orca");
    await waitForCalls("orca_pairing_status", 2);
  });

  it("has a header row with the hint, the state row and a password field with the save button", async () => {
    await openPairing();
    await expect($("#orca-pairing-help")).toHaveAttribute("aria-label", "このマシンの Orca の説明");
    await expect($("#orca-pairing-items .item-name")).toHaveText("このマシンの Orca");
    await expect($("#orca-pairing-items .status.off")).toHaveText("未設定");
    expect(await count("#orca-pairing-items .text-btn")).toBe(0);
    await expect($("#orca-pairing-link")).toHaveAttribute("type", "password");
    await expect($("#orca-pairing-link")).toHaveAttribute("aria-label", "ペアリングリンク");
    expect(await textsOf("#orca-pairing-form .text-btn")).toEqual(["保存"]);
  });

  it("calls orca_pairing_save with the link from 保存, empties the field at once and shows the pairing", async () => {
    await openPairing();
    const save = await mock("orca_pairing_save", holds);
    await $("#orca-pairing-link").setValue(LINK);
    await $("#orca-pairing-save").click();
    expect(await waitForCalls(save)).toEqual([{ link: LINK }]);
    await expect($("#orca-pairing-link")).toHaveValue("");
    await expect($("#orca-pairing-save")).toBeDisabled();
    await release(save, { paired: true });
    await expect($("#orca-pairing-items .status.ok")).toHaveText("ペアリング済み");
    await expect($("#orca-pairing-save")).toBeEnabled();
    await expect($(CARDS)).not.toExist();
  });

  it("saves nothing for an empty field", async () => {
    await openPairing();
    const save = await mock("orca_pairing_save", { paired: true });
    await $("#orca-pairing-link").setValue("  ");
    await $("#orca-pairing-save").click();
    await browser.pause(300);
    expect(await callsOf(save)).toEqual([]);
  });

  it("shows the words of a refused link on a card and stays unset", async () => {
    await openPairing();
    const reason = "ペアリングリンクの形が正しくありません";
    await mock("orca_pairing_save", rejects(reason));
    await $("#orca-pairing-link").setValue("not a link");
    await $("#orca-pairing-save").click();
    await expect($(CARD)).toHaveText(reason);
    await expect($("#orca-pairing-items .status.off")).toHaveText("未設定");
    await expect($("#orca-pairing-link")).toHaveValue("");
  });

  it("revokes the pairing from 取り消す and goes back to 未設定", async () => {
    await openPairing({ orca_pairing_status: { paired: true } });
    const revoke = await mock("orca_pairing_revoke", { paired: false });
    await $('#orca-pairing-items [aria-label="ペアリングを取り消す"]').click();
    expect(await waitForCalls(revoke)).toEqual([null]);
    await expect($("#orca-pairing-items .status.off")).toHaveText("未設定");
    expect(await count("#orca-pairing-items .text-btn")).toBe(0);
  });

  it("writes the words to the log, with no card, when the pairing cannot be read", async () => {
    await openPairing({ orca_pairing_status: rejects("キーチェーンを読めません") });
    await waitForLog("キーチェーンを読めません");
    await expect($(CARDS)).not.toExist();
  });

  it("opens a hint that says the link is made for This computer, and that the token stays out of the screen", async () => {
    await openPairing();
    await $("#orca-pairing-help").click();
    await expect($("#orca-pairing-help")).toHaveAttribute("aria-expanded", "true");
    await expect($('[role="dialog"][aria-label="このマシンの Orca"]')).toHaveText(expect.stringContaining("This computer"));
    await expect($('[role="dialog"][aria-label="このマシンの Orca"]')).toHaveText(expect.stringContaining("トークンは OS の資格情報の保管場所"));
  });
});

describe("settings: terminal colors (the Orca tab, A-14, A-15)", () => {
  async function openOrcaTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("orca");
    await expect($("#settings-panel-orca")).toBeDisplayed();
  }

  const names = (id: string) => textsOf(`#${id} option`);
  const swatch = (slot: "light" | "dark") =>
    browser.execute(
      (s) => {
        const box = document.getElementById(`terminal-theme-${s}`)!.parentElement!.querySelector<HTMLElement>(".theme-swatch")!;
        return { theme: box.dataset.theme, background: getComputedStyle(box).backgroundColor, color: getComputedStyle(box).color, dots: box.querySelectorAll(".theme-dots i").length, red: getComputedStyle(box.querySelectorAll<HTMLElement>(".theme-dots i")[1]!).backgroundColor };
      },
      slot,
    );

  it("puts the card of the colors at the top, with a row for the light and one for the dark appearance", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes() });
    expect(await textsOf("#settings-panel-orca > .card h2")).toEqual(["ターミナルの配色", "エディタ", "サーバーを置いた PC", "このマシンの Orca"]);
    expect(await textsOf("#terminal-theme-items .item-name")).toEqual(["外観", "ライト", "ダーク"]);
    expect(await textsOf("#terminal-theme-items .item-meta")).toEqual(["ターミナルが使うテーマ", "ライトの外観で使うテーマ", "ダークの外観で使うテーマ"]);
  });

  it("offers every theme in each row and shows the chosen one with its swatch", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes({ light: "One Light", dark: "Dracula" }) });
    const all = ["Ghostty Default Style Dark", "Builtin Tango Light", "Dracula", "One Light"];
    expect(await names("terminal-theme-light")).toEqual(all);
    expect(await names("terminal-theme-dark")).toEqual(all);
    await expect($("#terminal-theme-light")).toHaveValue("One Light");
    await expect($("#terminal-theme-dark")).toHaveValue("Dracula");
    expect(await swatch("light")).toEqual({ theme: "One Light", background: "rgb(253, 246, 227)", color: "rgb(101, 123, 131)", dots: 16, red: "rgb(220, 50, 47)" });
    expect(await swatch("dark")).toEqual({ theme: "Dracula", background: "rgb(40, 42, 54)", color: "rgb(248, 248, 242)", dots: 16, red: "rgb(255, 85, 85)" });
  });

  it("saves the theme chosen for one appearance with the other as it is, and draws its swatch", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes({ light: "One Light", dark: "Dracula" }) });
    const set = await mock("terminal_theme_set", { light: "One Light", dark: "Ghostty Default Style Dark", appearance: "system" });
    await chooseTheme("dark", "Ghostty Default Style Dark");
    expect(await waitForCalls(set)).toEqual([{ selection: { light: "One Light", dark: "Ghostty Default Style Dark", appearance: "system" } }]);
    await browser.waitUntil(async () => (await swatch("dark")).theme === "Ghostty Default Style Dark", { timeoutMsg: "the swatch never changed" });
    expect((await swatch("dark")).background).toBe("rgb(16, 32, 58)");
    expect((await swatch("light")).theme).toBe("One Light");
    await expect($("#terminal-theme-dark")).toHaveValue("Ghostty Default Style Dark");
    await expect($("#terminal-theme-dark")).toBeEnabled();
    await expect($(CARDS)).not.toExist();
  });

  it("offers system, light and dark for the appearance, with the system's as the default", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes() });
    expect(await names("terminal-theme-appearance")).toEqual(["システムに合わせる", "ライト", "ダーク"]);
    await expect($("#terminal-theme-appearance")).toHaveValue("system");
    await expect($("#terminal-theme-appearance")).toHaveAttribute("aria-label", "ターミナルの外観");
  });

  it("shows the saved appearance", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes({ appearance: "dark" }) });
    await expect($("#terminal-theme-appearance")).toHaveValue("dark");
  });

  it("saves the appearance chosen with both themes as they are", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes({ light: "One Light", dark: "Dracula" }) });
    const set = await mock("terminal_theme_set", { light: "One Light", dark: "Dracula", appearance: "light" });
    await chooseAppearance("light");
    expect(await waitForCalls(set)).toEqual([{ selection: { light: "One Light", dark: "Dracula", appearance: "light" } }]);
    await expect($("#terminal-theme-appearance")).toHaveValue("light");
    await expect($("#terminal-theme-appearance")).toBeEnabled();
    await expect($(CARDS)).not.toExist();
  });

  it("keeps the appearance when a theme is chosen", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes({ appearance: "dark" }) });
    const set = await mock("terminal_theme_set", { light: "Dracula", dark: "Ghostty Default Style Dark", appearance: "dark" });
    await chooseTheme("light", "Dracula");
    expect(await waitForCalls(set)).toEqual([{ selection: { light: "Dracula", dark: "Ghostty Default Style Dark", appearance: "dark" } }]);
  });

  it("shows the message of a failed save of the appearance and puts the saved one back", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes() });
    await mock("terminal_theme_set", rejects("保存できません"));
    await chooseAppearance("dark");
    await expect($(CARD)).toHaveText("保存できません");
    await expect($("#terminal-theme-appearance")).toHaveValue("system");
    await expect($("#terminal-theme-appearance")).toBeEnabled();
  });

  it("shows the message of a failed save and puts the chosen theme back", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes({ light: "One Light", dark: "Dracula" }) });
    await mock("terminal_theme_set", rejects("テーマ Nope は選べません"));
    await chooseTheme("light", "Dracula");
    await expect($(CARD)).toHaveText("テーマ Nope は選べません");
    await expect($("#terminal-theme-light")).toHaveValue("One Light");
    await expect($("#terminal-theme-light")).toBeEnabled();
    expect((await swatch("light")).theme).toBe("One Light");
  });

  it("asks for the themes at startup and by itself saves nothing", async () => {
    await openOrcaTab({ terminal_themes: terminalThemes() });
    expect(await callsOf("terminal_themes")).toEqual([null]);
    expect(await callsOf("terminal_theme_set")).toEqual([]);
  });

  it("writes the message of a failed read to the log, and draws no rows", async () => {
    await openOrcaTab({ terminal_themes: rejects("テーマを読めません") });
    await waitForLog("テーマを読めません");
    expect(await count("#terminal-theme-items .item")).toBe(0);
  });
});

describe("settings: editor (the Orca tab, A-18)", () => {
  async function openOrcaTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("orca");
    await expect($("#settings-panel-orca")).toBeDisplayed();
  }

  const typeMs = (text: string) =>
    browser.execute(
      (id, t) => {
        if (!window.__e2e_once__(id)) return;
        const input = document.getElementById("editor-autosave") as HTMLInputElement;
        input.value = t;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      },
      onceId(),
      text,
    );

  it("has a card below the terminal colors with the time before the automatic save, 1000 ms to start with", async () => {
    await openOrcaTab();
    expect(await textsOf("#editor-items .item-name")).toEqual(["自動保存までの時間"]);
    await expect($("#editor-autosave")).toHaveValue("1000");
    await expect($("#editor-autosave")).toHaveAttribute("min", "100");
    await expect($("#editor-autosave")).toHaveAttribute("max", "3000");
    await expect($("#editor-autosave")).toHaveAttribute("step", "100");
    expect(await textsOf("#editor-items .item-meta")).toEqual(["ms"]);
    expect(await callsOf("editor_settings")).toEqual([null]);
    expect(await callsOf("editor_settings_set")).toEqual([]);
  });

  it("shows the time that was saved", async () => {
    await openOrcaTab({ editor_settings: { autosaveMs: 2500, autosaveMin: 100, autosaveMax: 3000, autosaveStep: 100 } });
    await expect($("#editor-autosave")).toHaveValue("2500");
  });

  it("sends the number typed and shows the value Rust answers", async () => {
    await openOrcaTab();
    const set = await mock("editor_settings_set", { autosaveMs: 100, autosaveMin: 100, autosaveMax: 3000, autosaveStep: 100 });
    await typeMs("50");
    expect(await waitForCalls(set)).toEqual([{ autosaveMs: 50 }]);
    await expect($("#editor-autosave")).toHaveValue("100");
    await expect($("#editor-autosave")).toBeEnabled();
    await expect($(CARDS)).not.toExist();
  });

  it("sends nothing for what is not a number, and shows the time held", async () => {
    await openOrcaTab();
    const set = await mock("editor_settings_set", { autosaveMs: 100, autosaveMin: 100, autosaveMax: 3000, autosaveStep: 100 });
    await typeMs("");
    await expect($("#editor-autosave")).toHaveValue("1000");
    expect(await callsOf(set)).toEqual([]);
  });

  it("shows the message of a failed save and puts the time held back", async () => {
    await openOrcaTab();
    await mock("editor_settings_set", rejects("editor-settings.json を書けません"));
    await typeMs("300");
    await expect($(CARD)).toHaveText("editor-settings.json を書けません");
    await expect($("#editor-autosave")).toHaveValue("1000");
    await expect($("#editor-autosave")).toBeEnabled();
  });

  it("opens a hint with the range from the ? of the card", async () => {
    await openOrcaTab();
    await $("#editor-help").click();
    await expect($('.pop[aria-label="エディタ"]')).toBeDisplayed();
    await expect($("#editor-help")).toHaveAttribute("aria-expanded", "true");
  });

  it("writes the message of a failed read to the log, and leaves the field empty", async () => {
    await openOrcaTab({ editor_settings: rejects("editor-settings.json を読めません") });
    await waitForLog("editor-settings.json を読めません");
    await expect($("#editor-autosave")).toHaveValue("");
    await expect($("#editor-autosave")).toBeDisabled();
  });
});

describe("settings: fonts (the Font tab, A-20)", () => {
  async function openFontTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("font");
    await expect($("#settings-panel-font")).toBeDisplayed();
  }

  const fontOf = (selector: string) =>
    browser.execute((s) => {
      const style = getComputedStyle(document.querySelector(s)!);
      return { size: style.fontSize, family: style.fontFamily };
    }, selector);
  const rootVar = (name: string) => browser.execute((n) => document.documentElement.style.getPropertyValue(n), name);
  // The family (quotes left out) of the element `selector` finds in `html`, made for the check: a screen that draws it is not open.
  const familyOfNew = (html: string, selector: string) =>
    browser.execute(
      (h, sel) => {
        const holder = document.createElement("div");
        holder.innerHTML = h;
        document.body.append(holder);
        const family = getComputedStyle(holder.querySelector(sel)!).fontFamily;
        holder.remove();
        return family.replace(/"/g, "");
      },
      html,
      selector,
    );
  const plainFamily = () => familyOfNew('<div class="plain">text</div>', ".plain");
  const codeFamily = () => familyOfNew('<div class="pop"><code>x</code></div>', "code");
  const options = (id: string) => browser.execute((i) => [...(document.getElementById(i) as HTMLSelectElement).options].map((o) => o.textContent), id);
  const selectedText = (id: string) => browser.execute((i) => (document.getElementById(i) as HTMLSelectElement).selectedOptions[0]!.textContent, id);

  it("has a card with a row for each place, in the order of the screens", async () => {
    await openFontTab();
    expect(await textsOf("#font-items .item-name")).toEqual(["アプリ全体", "メール", "カレンダー", "Todo", "Todo", "Slack", "Orca", "Orca", "Orca", "Orca", "等幅の文字"]);
    expect(await textsOf("#font-items .item-meta")).toEqual([
      "設定、メニュー、ポップアップ",
      "画面全体",
      "画面全体",
      "プロジェクト一覧",
      "作業スペース",
      "画面全体",
      "プロジェクト一覧",
      "作業スペース（チャットとファイル）",
      "作業スペース（ターミナル）",
      "エディタ",
      "書体のみ",
    ]);
    expect(await count("#font-items select")).toBe(21);
    expect(await count("#font-mono-size")).toBe(0);
    expect(await count("#font-mono-family")).toBe(1);
    expect(await callsOf("font_settings")).toEqual([null]);
    expect(await callsOf("font_families")).toEqual([null]);
    expect(await callsOf("font_settings_set")).toEqual([]);
  });

  it("offers the families of this Mac after the system's", async () => {
    await openFontTab();
    expect(await options("font-mail-family")).toEqual(["システム標準", "Hiragino Sans", "Menlo", "Times New Roman"]);
    expect(await options("font-orca-work-family")).toEqual(["システム標準", "Hiragino Sans", "Menlo", "Times New Roman"]);
    expect(await options("font-editor-family")).toEqual(["システム標準", "Hiragino Sans", "Menlo", "Times New Roman"]);
    for (const id of ["font-app-family", "font-orca-pane-family", "font-mono-family"]) expect(await options(id)).toEqual(["システム標準", "Hiragino Sans", "Menlo", "Times New Roman"]);
  });

  it("offers the sizes 8 to 32 px, and the half size the editor has", async () => {
    await openFontTab();
    const sizes = await options("font-mail-size");
    expect(sizes.length).toBe(25);
    expect([sizes[0], sizes[6], sizes[24]]).toEqual(["8 px", "14 px", "32 px"]);
    expect(await options("font-editor-size")).toContain("12.5 px");
    expect(await selectedText("font-editor-size")).toBe("12.5 px");
    expect(await selectedText("font-mail-size")).toBe("14 px");
  });

  it("shows the saved choice: the families and the sizes", async () => {
    await openFontTab({ font_settings: fontSettings({ mail: { family: "Menlo", size: 16 } }) });
    expect(await selectedText("font-mail-family")).toBe("Menlo");
    expect(await selectedText("font-mail-size")).toBe("16 px");
    expect(await selectedText("font-orca-work-family")).toBe("システム標準");
    expect(await selectedText("font-orca-work-size")).toBe("13 px");
    await expect($("#font-orca-work-size")).toBeEnabled();
    await expect($("#font-mail-size")).toBeEnabled();
  });

  it("keeps a saved family this Mac lacks in the select, and says so", async () => {
    await openFontTab({ font_settings: fontSettings({ slack: { family: "Gone Sans", size: 14 } }) });
    expect(await selectedText("font-slack-family")).toBe("Gone Sans（この Mac にありません）");
  });

  it("applies the saved choice at the start, before the settings are opened", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, font_settings: fontSettings({ calendar: { family: "Menlo", size: 21 } }) });
    await browser.waitUntil(async () => (await fontOf("#calendar")).size === "21px", { timeoutMsg: "the calendar never took the size" });
    expect((await fontOf("#calendar")).family).toContain("Menlo");
    expect(await rootVar("--ff-calendar")).toBe('"Menlo", var(--ff-base)');
    expect(await rootVar("--fs-calendar")).toBe("1.5");
    expect(await callsOf("font_settings")).toEqual([null]);
    expect(await callsOf("font_families")).toEqual([]);
    expect(await count("#font-items select")).toBe(0);
  });

  it("reads the families once, when the Font tab is first shown, and not again when it is shown again", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing });
    await waitForCalls("font_settings");
    await $("#nav-settings").click();
    await openTab("slack");
    expect(await callsOf("font_families")).toEqual([]);
    expect(await count("#font-items select")).toBe(0);
    await openTab("font");
    expect(await waitForCalls("font_families")).toEqual([null]);
    await browser.waitUntil(async () => (await options("font-mail-family")).length === 4, { timeoutMsg: "the families were never offered" });
    expect(await count("#font-items select")).toBe(21);
    await openTab("log");
    await openTab("font");
    await expect($("#settings-panel-font")).toBeDisplayed();
    expect(await callsOf("font_families")).toEqual([null]);
    expect(await callsOf("font_settings")).toEqual([null]);
  });

  it("draws a plain button of the screen with the family and size chosen too", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, font_settings: fontSettings({ calendar: { family: "Menlo", size: 21 } }) });
    await browser.waitUntil(async () => (await fontOf("#cal-today")).size === "16.5px", { timeoutMsg: "the button never took the size" });
    expect((await fontOf("#cal-today")).family).toContain("Menlo");
  });

  it("saves the size of a place whose family this Mac has lost, with the family it holds", async () => {
    await openFontTab({ font_settings: fontSettings({ slack: { family: "Gone Sans", size: 14 } }) });
    const set = await mock("font_settings_set", fontSettings({ slack: { family: "Gone Sans", size: 18 } }));
    await chooseOption("font-slack-size", "18");
    expect(await waitForCalls(set)).toEqual([{ area: "slack", family: "Gone Sans", size: 18 }]);
    expect(await selectedText("font-slack-family")).toBe("Gone Sans（この Mac にありません）");
  });

  it("sends the family chosen and draws the screen with it at once", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ mail: { family: "Hiragino Sans", size: 14 } }));
    await chooseOption("font-mail-family", "family:Hiragino Sans");
    expect(await waitForCalls(set)).toEqual([{ area: "mail", family: "Hiragino Sans", size: 14 }]);
    await browser.waitUntil(async () => (await fontOf("#mail-area")).family.includes("Hiragino Sans"), { timeoutMsg: "the mail never took the family" });
    expect((await fontOf("#inbox-header")).family).toContain("Hiragino Sans");
    expect(await plainFamily()).toContain("Hiragino Sans");
    expect(await plainFamily()).not.toContain("Arial");
    expect((await fontOf("#calendar")).family).not.toContain("Hiragino Sans");
    expect(await selectedText("font-mail-family")).toBe("Hiragino Sans");
    await expect($(CARDS)).not.toExist();
    await expect($("#font-mail-family")).toBeEnabled();
  });

  it("sends the size chosen and draws the screen with it at once, text that sets its own size in the same ratio", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ calendar: { family: null, size: 21 } }));
    const before = await browser.execute(() => parseFloat(getComputedStyle(document.getElementById("cal-title")!).fontSize));
    await chooseOption("font-calendar-size", "21");
    expect(await waitForCalls(set)).toEqual([{ area: "calendar", family: null, size: 21 }]);
    await browser.waitUntil(async () => (await fontOf("#calendar")).size === "21px", { timeoutMsg: "the calendar never took the size" });
    expect(before).toBe(20);
    expect(await browser.execute(() => getComputedStyle(document.getElementById("cal-title")!).fontSize)).toBe("30px");
    expect((await fontOf("#mail-area")).size).toBe("14px");
  });

  it("chooses the list and the work space of Todo apart", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ todoList: { family: "Menlo", size: 18 } }));
    await chooseOption("font-todo-list-size", "18");
    expect(await waitForCalls(set)).toEqual([{ area: "todoList", family: null, size: 18 }]);
    await browser.waitUntil(async () => (await fontOf("#left-todo-cards")).size === "18px", { timeoutMsg: "the list never took the size" });
    expect((await fontOf("#todo-body")).size).toBe("14px");
    expect(await rootVar("--fs-todo-work")).toBe("");
  });

  it("gives the screens of Todo, Slack and Orca their own variables", async () => {
    await openFontTab();
    const answers = [
      ["todoWork", { family: "Menlo", size: 16 }, "#todo-body", "font-todo-work-size", "16"],
      ["slack", { family: "Menlo", size: 15 }, "#slack-list", "font-slack-size", "15"],
      ["orcaList", { family: "Menlo", size: 17 }, "#orca-list", "font-orca-list-size", "17"],
    ] as const;
    for (const [area, pick, selector, id, size] of answers) {
      const set = await mock("font_settings_set", fontSettings({ [area]: pick }));
      await chooseOption(id, size);
      await waitForCalls(set);
      await browser.waitUntil(async () => (await fontOf(selector)).size === `${size}px`, { timeoutMsg: `${selector} never took the size` });
    }
  });

  it("goes back to the system's font and size", async () => {
    await openFontTab({ font_settings: fontSettings({ mail: { family: "Menlo", size: 20 } }) });
    await browser.waitUntil(async () => (await fontOf("#mail-area")).size === "20px");
    const set = await mock("font_settings_set", fontSettings());
    await chooseOption("font-mail-family", "own");
    expect(await waitForCalls(set)).toEqual([{ area: "mail", family: null, size: 20 }]);
    await browser.waitUntil(async () => (await fontOf("#mail-area")).family.includes("Menlo") === false);
    expect(await rootVar("--ff-mail")).toBe("");
    expect(await rootVar("--fs-mail")).toBe("");
    expect((await fontOf("#mail-area")).size).toBe("14px");
    expect(await plainFamily()).toBe("Arial, Helvetica, sans-serif");
  });

  it("saves the family and size chosen for the terminals", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ orcaWork: { family: "Menlo", size: 13 } }));
    await chooseOption("font-orca-work-family", "family:Menlo");
    expect(await waitForCalls(set)).toEqual([{ area: "orcaWork", family: "Menlo", size: 13 }]);
    await expect($("#font-orca-work-size")).toBeEnabled();
    const resized = await mock("font_settings_set", fontSettings({ orcaWork: { family: "Menlo", size: 16 } }));
    await chooseOption("font-orca-work-size", "16");
    expect(await waitForCalls(resized)).toEqual([{ area: "orcaWork", family: "Menlo", size: 16 }]);
    expect(await selectedText("font-orca-work-size")).toBe("16 px");
  });

  it("gives the editor its variables, apart from the terminals", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ editor: { family: "Menlo", size: 16 } }));
    await chooseOption("font-editor-size", "16");
    expect(await waitForCalls(set)).toEqual([{ area: "editor", family: null, size: 16 }]);
    await browser.waitUntil(async () => (await rootVar("--editor-size")) === "16px");
    expect(await rootVar("--editor-family")).toBe('"Menlo", ui-monospace, Menlo, monospace');
  });

  it("puts no variable on the root while the app, the pane of Orca and the monospace text have their first values", async () => {
    await openFontTab();
    for (const name of ["--ff-app", "--fs-app", "--ff-orca-pane", "--fs-orca-pane", "--ff-mono"]) expect(await rootVar(name)).toBe("");
    expect((await fontOf("body")).size).toBe("14px");
    expect((await fontOf("#orca-work")).size).toBe("14px");
    expect((await fontOf("#orca-files")).size).toBe("14px");
    expect((await fontOf("body")).family.replace(/"/g, "")).toBe("-apple-system, sans-serif");
    expect(await plainFamily()).toBe("Arial, Helvetica, sans-serif");
    expect(await selectedText("font-app-family")).toBe("システム標準");
    expect(await selectedText("font-app-size")).toBe("14 px");
    expect(await selectedText("font-orca-pane-size")).toBe("14 px");
  });

  it("sends the family chosen for the whole app, and draws the places at the system's family with it too", async () => {
    await openFontTab({ font_settings: fontSettings({ mail: { family: "Hiragino Sans", size: 16 } }) });
    const set = await mock("font_settings_set", fontSettings({ app: { family: "Menlo", size: 14 }, mail: { family: "Hiragino Sans", size: 16 } }));
    await chooseOption("font-app-family", "family:Menlo");
    expect(await waitForCalls(set)).toEqual([{ area: "app", family: "Menlo", size: 14 }]);
    await browser.waitUntil(async () => (await fontOf("body")).family.includes("Menlo"), { timeoutMsg: "the app never took the family" });
    expect(await rootVar("--ff-app")).toBe('"Menlo", -apple-system, sans-serif');
    expect((await fontOf("#calendar")).family).toContain("Menlo");
    expect((await fontOf("#orca-list")).family).toContain("Menlo");
    expect((await fontOf("#orca-work")).family).toContain("Menlo");
    expect((await fontOf("#mail-area")).family).toContain("Hiragino Sans");
    expect(await selectedText("font-app-family")).toBe("Menlo");
  });

  it("sends the size chosen for the whole app, and draws only the parts outside the places with it", async () => {
    await openFontTab({ font_settings: fontSettings({ slack: { family: null, size: 16 } }) });
    const set = await mock("font_settings_set", fontSettings({ app: { family: null, size: 21 }, slack: { family: null, size: 16 } }));
    await chooseOption("font-app-size", "21");
    expect(await waitForCalls(set)).toEqual([{ area: "app", family: null, size: 21 }]);
    await browser.waitUntil(async () => (await fontOf("body")).size === "21px", { timeoutMsg: "the app never took the size" });
    expect(await rootVar("--fs-app")).toBe("1.5");
    expect(await browser.execute(() => getComputedStyle(document.querySelector("#font-items .item-meta")!).fontSize)).toBe("18px");
    for (const selector of ["#mail-area", "#calendar", "#left-todo-cards", "#todo-body", "#orca-list", "#orca-work", "#orca-files"]) expect((await fontOf(selector)).size).toBe("14px");
    expect((await fontOf("#slack-list")).size).toBe("16px");
  });

  it("keeps the settings inside the window at the largest size of the whole app", async () => {
    await openFontTab({ font_settings: fontSettings({ app: { family: null, size: 32 } }) });
    await browser.waitUntil(async () => (await fontOf("body")).size === "32px", { timeoutMsg: "the app never took the size" });
    const overflow = await browser.execute(() => {
      const check = (id: string) => {
        const el = document.getElementById(id)!;
        return el.scrollWidth - el.clientWidth;
      };
      return { settings: check("settings"), side: check("settings-side"), tabs: check("settings-tabs"), main: check("settings-main") };
    });
    expect(overflow.settings).toBeLessThanOrEqual(0);
    expect(overflow.side).toBeLessThanOrEqual(0);
    expect(overflow.tabs).toBeLessThanOrEqual(0);
    expect(overflow.main).toBeLessThanOrEqual(0);
    await expect($("#font-app-size")).toBeDisplayed();
    await expect($("#font-mono-family")).toBeDisplayed();
  });

  it("sends the family and size chosen for the chat and the files of the work pane of Orca, and draws them at once", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ orcaPane: { family: "Menlo", size: 21 } }));
    await chooseOption("font-orca-pane-family", "family:Menlo");
    expect(await waitForCalls(set)).toEqual([{ area: "orcaPane", family: "Menlo", size: 14 }]);
    await browser.waitUntil(async () => (await fontOf("#orca-work")).size === "21px", { timeoutMsg: "the pane never took the size" });
    expect(await rootVar("--ff-orca-pane")).toBe('"Menlo", var(--ff-base)');
    expect(await rootVar("--fs-orca-pane")).toBe("1.5");
    for (const selector of ["#orca-work", "#orca-files"]) {
      expect((await fontOf(selector)).family).toContain("Menlo");
      expect((await fontOf(selector)).size).toBe("21px");
    }
    expect((await fontOf("#orca-list")).size).toBe("14px");
    expect((await fontOf("#orca-list")).family).not.toContain("Menlo");
    expect(await browser.execute(() => getComputedStyle(document.getElementById("orca-files-title")!).fontSize)).toBe("18px");
  });

  it("sends the family of the monospace text with no size that counts, and puts it in front of the stacks", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ mono: { family: "Menlo", size: 14 } }));
    await chooseOption("font-mono-family", "family:Menlo");
    expect(await waitForCalls(set)).toEqual([{ area: "mono", family: "Menlo", size: 14 }]);
    await browser.waitUntil(async () => (await rootVar("--ff-mono")) !== "", { timeoutMsg: "the monospace never took the family" });
    expect(await rootVar("--ff-mono")).toBe('"Menlo",');
    expect(await plainFamily()).toBe("Arial, Helvetica, sans-serif");
    expect(await codeFamily()).toBe("Menlo, ui-monospace, monospace");
    expect(await rootVar("--fs-mono")).toBe("");
    expect((await fontOf("body")).family).not.toContain("Menlo");
    expect(await count("#font-mono-size")).toBe(0);
    await expect($("#font-mono-family")).toBeEnabled();
    expect(await selectedText("font-mono-family")).toBe("Menlo");
  });

  it("goes back to the monospace stacks as they were when the system's is chosen", async () => {
    await openFontTab({ font_settings: fontSettings({ mono: { family: "Menlo", size: 14 } }) });
    await browser.waitUntil(async () => (await rootVar("--ff-mono")) === '"Menlo",');
    const set = await mock("font_settings_set", fontSettings());
    await chooseOption("font-mono-family", "own");
    expect(await waitForCalls(set)).toEqual([{ area: "mono", family: null, size: 14 }]);
    await browser.waitUntil(async () => (await rootVar("--ff-mono")) === "", { timeoutMsg: "the monospace never went back" });
    expect(await plainFamily()).toBe("Arial, Helvetica, sans-serif");
    expect(await codeFamily()).toBe("ui-monospace, monospace");
  });

  it("applies the saved choice of the new places at the start", async () => {
    await boot({
      inbox: inbox(),
      slack_load: slackLoad,
      slack_check: checked([]),
      claude_status: claudeMissing,
      font_settings: fontSettings({ app: { family: "Menlo", size: 18 }, orcaPane: { family: null, size: 16 }, mono: { family: "Hiragino Sans", size: 14 } }),
    });
    await browser.waitUntil(async () => (await fontOf("body")).size === "18px", { timeoutMsg: "the app never took the size" });
    expect((await fontOf("body")).family).toContain("Menlo");
    expect((await fontOf("#orca-work")).size).toBe("16px");
    expect(await rootVar("--ff-mono")).toBe('"Hiragino Sans",');
    expect(await rootVar("--ff-orca-pane")).toBe("");
  });

  it("shows the message of a failed save and puts the choice held back", async () => {
    await openFontTab();
    await mock("font_settings_set", rejects("font-settings.json を書けません"));
    await chooseOption("font-slack-size", "20");
    await expect($(CARD)).toHaveText("font-settings.json を書けません");
    expect(await selectedText("font-slack-size")).toBe("14 px");
    await expect($("#font-slack-size")).toBeEnabled();
    expect((await fontOf("#slack-list")).size).toBe("14px");
  });

  it("writes the message of a failed read to the log, and draws no row", async () => {
    await openFontTab({ font_settings: rejects("font-settings.json を読めません") });
    await waitForLog("font-settings.json を読めません");
    expect(await count("#font-items .item")).toBe(0);
  });

  it("writes the message of a failed list of families to the log, with the system's alone to choose", async () => {
    await openFontTab({ font_families: rejects("書体の一覧を読めません") });
    await waitForLog("書体の一覧を読めません");
    expect(await options("font-mail-family")).toEqual(["システム標準"]);
  });

  it("opens a hint from the ? of the card", async () => {
    await openFontTab();
    await $("#font-help").click();
    await expect($('.pop[aria-label="フォント"]')).toBeDisplayed();
    await expect($("#font-help")).toHaveAttribute("aria-expanded", "true");
  });
});

describe("settings: menu (the メニュー tab, A-50)", () => {
  type Entry = [string, boolean];
  const list = (...entries: Entry[]) => ({ items: entries.map(([screen, enabled]) => ({ screen, enabled })) });
  const FIRST: Entry[] = [["orca", true], ["mail", true], ["calendar", true], ["todo", true], ["slack", true], ["database", true], ["jira", true]];
  const SAVED: Entry[] = [["slack", true], ["mail", true], ["database", true], ["calendar", false], ["todo", true], ["orca", false], ["jira", true]];

  async function openMenuTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("menu");
    await expect($("#settings-panel-menu")).toBeDisplayed();
  }

  const rows = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#menu-items .menu-row")].map((r) => ({
        screen: r.dataset.screen,
        name: r.querySelector(".item-name")!.textContent,
        key: r.querySelector(".menu-key")!.textContent,
        on: r.querySelector(".switch")?.getAttribute("aria-checked") ?? null,
        dimmed: r.classList.contains("menu-row-off"),
      })),
    );
  const order = async () => (await rows()).map((r) => r.screen);
  const sidebar = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#left-nav .nav-item")].filter((e) => e.offsetParent !== null).map((e) => [e.id, e.dataset.shortcut]),
    );
  // The pointer on the grip of the row `from`, as the page gets it (WebDriver's click sends no pointerdown): it presses, moves to the top (before) or the bottom (after) of the row `to`, and is released when `release`.
  const drag = (from: string, to: string, place: "before" | "after", release = true) =>
    browser.execute(
      (a, b, p, up, once) => {
        if (!window.__e2e_once__(once)) return;
        const rowOf = (s: string) => document.querySelector<HTMLElement>(`#menu-items [data-screen="${s}"]`)!;
        const grip = rowOf(a).querySelector<HTMLElement>(".menu-grip")!;
        const g = grip.getBoundingClientRect();
        const x = g.left + g.width / 2;
        const init = (y: number, buttons: number) => ({ bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 6, isPrimary: true });
        grip.dispatchEvent(new PointerEvent("pointerdown", init(g.top + g.height / 2, 1)));
        const t = rowOf(b).getBoundingClientRect();
        const y = p === "before" ? t.top + 2 : t.bottom - 2;
        document.dispatchEvent(new PointerEvent("pointermove", init(y, 1)));
        if (up) document.dispatchEvent(new PointerEvent("pointerup", init(y, 0)));
      },
      from,
      to,
      place,
      release,
      onceId(),
    );
  const sw = (screen: string) => $(`#menu-items [data-screen="${screen}"] .switch`);

  it("draws a row for each screen in the saved order, with its key, and the switch of each but the inbox", async () => {
    await openMenuTab({ side_menu_settings: list(...SAVED) });
    await waitForCount("#menu-items .menu-row", 7);
    expect(await rows()).toEqual([
      { screen: "slack", name: "Slack", key: "⌘1", on: "true", dimmed: false },
      { screen: "mail", name: "受信トレイ", key: "⌘2", on: null, dimmed: false },
      { screen: "database", name: "データベース", key: "⌘3", on: "true", dimmed: false },
      { screen: "calendar", name: "カレンダー", key: "—", on: "false", dimmed: true },
      { screen: "todo", name: "Todo", key: "⌘4", on: "true", dimmed: false },
      { screen: "orca", name: "開発", key: "—", on: "false", dimmed: true },
      { screen: "jira", name: "Jira", key: "⌘5", on: "true", dimmed: false },
    ]);
    await expect($('#menu-items [data-screen="mail"] .menu-always')).toHaveText("常に表示");
    expect(await count("#menu-items .switch")).toBe(6);
    expect(await count("#menu-items .menu-icon svg")).toBe(7);
    expect(await callsOf("side_menu_settings_set")).toEqual([]);
  });

  it("saves the whole list in the new order when a row is dragged, and the sidebar and the keys follow", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 7);
    const saved = list(["slack", true], ["orca", true], ["mail", true], ["calendar", true], ["todo", true], ["database", true], ["jira", true]);
    const set = await mock("side_menu_settings_set", saved);
    await drag("slack", "orca", "before");
    expect(await waitForCalls(set)).toEqual([{ items: saved.items }]);
    await browser.waitUntil(async () => (await order()).join() === "slack,orca,mail,calendar,todo,database,jira");
    expect((await rows()).map((r) => r.key)).toEqual(["⌘1", "⌘2", "⌘3", "⌘4", "⌘5", "⌘6", "⌘7"]);
    expect(await sidebar()).toEqual([["nav-slack", "⌘1"], ["nav-orca", "⌘2"], ["nav-mail", "⌘3"], ["nav-calendar", "⌘4"], ["nav-todo", "⌘5"], ["nav-database", "⌘6"], ["nav-jira", "⌘7"]]);
  });

  it("drags a row to the end of the list, and keeps each row's switch as it was", async () => {
    await openMenuTab({ side_menu_settings: list(...SAVED) });
    await waitForCount("#menu-items .menu-row", 7);
    const saved = list(["mail", true], ["database", true], ["calendar", false], ["todo", true], ["orca", false], ["jira", true], ["slack", true]);
    const set = await mock("side_menu_settings_set", saved);
    await drag("slack", "jira", "after");
    expect(await waitForCalls(set)).toEqual([{ items: saved.items }]);
    await browser.waitUntil(async () => (await sidebar()).map(([id]) => id).join() === "nav-mail,nav-database,nav-todo,nav-jira,nav-slack");
    expect((await rows()).map((r) => r.key)).toEqual(["⌘1", "⌘2", "—", "⌘3", "—", "⌘4", "⌘5"]);
  });

  it("saves nothing for a drop where the row was, and for an Escape", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 7);
    const set = await mock("side_menu_settings_set", list(...FIRST));
    await drag("todo", "todo", "before");
    await drag("todo", "orca", "before", false);
    await browser.waitUntil(async () => (await order())[0] === "todo");
    await browser.execute((once) => window.__e2e_once__(once) && document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), onceId());
    await browser.waitUntil(async () => (await order()).join() === "orca,mail,calendar,todo,slack,database,jira");
    await browser.execute((once) => window.__e2e_once__(once) && document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 6 })), onceId());
    expect(await callsOf(set)).toEqual([]);
    expect(await order()).toEqual(["orca", "mail", "calendar", "todo", "slack", "database", "jira"]);
  });

  it("saves the list with the screen off when its switch is pressed, and the sidebar drops it and renumbers the keys", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 7);
    const saved = list(["orca", true], ["mail", true], ["calendar", false], ["todo", true], ["slack", true], ["database", true], ["jira", true]);
    const set = await mock("side_menu_settings_set", saved);
    await sw("calendar").click();
    expect(await waitForCalls(set)).toEqual([{ items: saved.items }]);
    await browser.waitUntil(async () => (await rows())[2]!.dimmed);
    expect((await rows()).map((r) => [r.key, r.on])).toEqual([["⌘1", "true"], ["⌘2", null], ["—", "false"], ["⌘3", "true"], ["⌘4", "true"], ["⌘5", "true"], ["⌘6", "true"]]);
    await expect($("#nav-calendar")).not.toBeDisplayed();
    expect(await sidebar()).toEqual([["nav-orca", "⌘1"], ["nav-mail", "⌘2"], ["nav-todo", "⌘3"], ["nav-slack", "⌘4"], ["nav-database", "⌘5"], ["nav-jira", "⌘6"]]);
    await expect(sw("calendar")).toBeEnabled();
  });

  it("saves the list with the screen on when the switch of an off screen is pressed", async () => {
    await openMenuTab({ side_menu_settings: list(...SAVED) });
    await waitForCount("#menu-items .menu-row", 7);
    const saved = list(["slack", true], ["mail", true], ["database", true], ["calendar", true], ["todo", true], ["orca", false], ["jira", true]);
    const set = await mock("side_menu_settings_set", saved);
    await sw("calendar").click();
    expect(await waitForCalls(set)).toEqual([{ items: saved.items }]);
    await browser.waitUntil(async () => (await rows())[3]!.key === "⌘4");
    await expect($("#nav-calendar")).toBeDisplayed();
    expect((await rows()).map((r) => r.key)).toEqual(["⌘1", "⌘2", "⌘3", "⌘4", "⌘5", "—", "⌘6"]);
    expect(await sidebar()).toEqual([["nav-slack", "⌘1"], ["nav-mail", "⌘2"], ["nav-database", "⌘3"], ["nav-calendar", "⌘4"], ["nav-todo", "⌘5"], ["nav-jira", "⌘6"]]);
  });

  it("shows the message of a failed save of a switch, and puts the rows and the sidebar back as saved", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 7);
    const set = await mock("side_menu_settings_set", rejects("side-menu.json を書けません"));
    await sw("todo").click();
    await waitForCalls(set);
    await expect($(CARD)).toHaveText("side-menu.json を書けません");
    await browser.waitUntil(async () => (await rows())[3]!.on === "true");
    expect((await rows()).map((r) => [r.dimmed, r.key])).toEqual([[false, "⌘1"], [false, "⌘2"], [false, "⌘3"], [false, "⌘4"], [false, "⌘5"], [false, "⌘6"], [false, "⌘7"]]);
    await expect($("#nav-todo")).toBeDisplayed();
    await expect(sw("todo")).toBeEnabled();
  });

  it("shows the message of a failed save of a drag, and puts the rows back in the saved order", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 7);
    const set = await mock("side_menu_settings_set", rejects("side-menu.json を書けません"));
    await drag("database", "orca", "before");
    await waitForCalls(set);
    await expect($(CARD)).toHaveText("side-menu.json を書けません");
    await browser.waitUntil(async () => (await order()).join() === "orca,mail,calendar,todo,slack,database,jira");
    expect((await sidebar()).map(([id]) => id)).toEqual(["nav-orca", "nav-mail", "nav-calendar", "nav-todo", "nav-slack", "nav-database", "nav-jira"]);
  });

  it("writes the message of a failed read to the log, and draws no row", async () => {
    await openMenuTab({ side_menu_settings: rejects("side-menu.json を読めません") });
    await waitForLog("side-menu.json を読めません");
    expect(await count("#menu-items .menu-row")).toBe(0);
  });

  it("opens a hint from the ? of the card", async () => {
    await openMenuTab();
    await $("#menu-help").click();
    await expect($('.pop[aria-label="メニュー"]')).toBeDisplayed();
    await expect($("#menu-help")).toHaveAttribute("aria-expanded", "true");
  });
});

describe("settings: iCloud (M-13)", () => {
  const first = { address: "hanako@icloud.com" };
  const second = { address: "taro@me.com" };
  const ok = { state: "ok" };
  const lapsed = { state: "needsLogin" };
  const withIcloud = () => ({ ...inbox(), threads: [...inbox().threads, thread("i1", "iCloud unread", true, first.address)], historyIds: { ...inbox().historyIds, [first.address]: "1700:5" } });
  const openIcloud = async (list: unknown[], check: unknown = ok, mail: unknown = inbox()) => {
    await boot({ inbox: mail, slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, icloud_accounts: list, icloud_check: check });
    await $("#nav-settings").click();
    await expect($("#settings")).toBeDisplayed();
    await openTab("icloud");
    await waitForCalls("icloud_accounts");
  };
  const unlinkOf = (address: string) => $(`button[aria-label="${address} の接続を解除"]`);
  const addForm = async (address: string, password: string) => {
    await $("#icloud-address").setValue(address);
    await $("#icloud-password").setValue(password);
    await $("#icloud-add-button").click();
  };

  it("reads the accounts only when the tab is shown, asks iCloud about each, and draws its row with the name, avatar and state", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, icloud_accounts: [first, second], icloud_check: ok });
    await $("#nav-settings").click();
    expect(await callsOf("icloud_accounts")).toHaveLength(0);
    expect(await callsOf("icloud_check")).toHaveLength(0);
    await openTab("icloud");
    await waitForCalls("icloud_accounts");
    expect(await waitForCalls("icloud_check", 2)).toEqual([{ address: first.address }, { address: second.address }]);
    await waitForText("#icloud-accounts .status", "接続中");
    expect(await textsOf("#icloud-accounts .item-name")).toEqual([first.address, second.address]);
    expect(await textsOf("#icloud-accounts .status")).toEqual(["接続中", "接続中"]);
    await expect($$("#icloud-accounts .status")[0]).toHaveElementClass("ok");
    await expect($$("#icloud-accounts .avatar")[0]).toHaveText("H");
    await expect($$("#icloud-accounts .item-meta")[0]).not.toHaveElementClass("warn");
    await expect($("#icloud-accounts").$("button=入れ直す")).not.toExist();
  });

  it("has the header row with the logo and the ? hint, the rows and the add form", async () => {
    await openIcloud([first]);
    await expect($("#settings-panel-icloud .card-head .logo.icloud svg")).toExist();
    await expect($("#settings-panel-icloud .card-head h2")).toHaveText(expect.stringContaining("iCloud"));
    await expect($("#icloud-help")).toHaveAttribute("aria-label", "iCloud アカウントの追加方法");
    await expect($("#icloud-address")).toHaveAttribute("type", "email");
    await expect($("#icloud-address")).toHaveAttribute("placeholder", "メールアドレス");
    await expect($("#icloud-password")).toHaveAttribute("type", "password");
    await expect($("#icloud-password")).toHaveAttribute("placeholder", "App 用パスワード");
    await expect($("#icloud-add-button")).toHaveText("追加");
  });

  it("opens the steps of adding an account from the ? and closes them with the same button", async () => {
    await openIcloud([]);
    await $("#icloud-help").click();
    const hint = $('.pop[role="dialog"]');
    await expect(hint).toHaveText(expect.stringContaining("App 用パスワード"));
    await expect(hint).toHaveText(expect.stringContaining("account.apple.com"));
    await $("#icloud-help").click();
    await expect(hint).not.toExist();
  });

  it("says so when no account is added", async () => {
    await openIcloud([]);
    await expect($("#icloud-accounts .card-empty")).toHaveText("アカウントはまだありません");
    expect(await callsOf("icloud_check")).toEqual([]);
  });

  it("marks an account whose password iCloud refuses as 入れ直しが必要 and offers 入れ直す, and one that could not be asked as 確認できません with the reason", async () => {
    await openIcloud([first, second], holds);
    const check = "icloud_check";
    await waitForCalls(check, 2);
    expect(await textsOf("#icloud-accounts .status")).toEqual(["確認中", "確認中"]);
    await release(check, lapsed);
    await release(check, { state: "error", message: "iCloud に接続できません: timed out" });
    await waitForText("#icloud-accounts .status", "確認できません");
    expect(await textsOf("#icloud-accounts .status")).toEqual(["入れ直しが必要", "確認できません"]);
    await expect($$("#icloud-accounts .status")[0]).toHaveElementClass("warn");
    expect(await textsOf("#icloud-accounts .item-meta")).toEqual(["App 用パスワードが無効になりました", "iCloud に接続できません: timed out"]);
    await expect($$("#icloud-accounts .item-meta")[0]).toHaveElementClass("warn");
    await expect($$("#icloud-accounts .item-meta")[1]).toHaveElementClass("warn");
    expect(await count("#icloud-accounts .text-btn")).toBe(3);
    await expect($('button[aria-label="hanako@icloud.com の App 用パスワードを入れ直す"]')).toExist();
    await expect($('button[aria-label="taro@me.com の App 用パスワードを入れ直す"]')).not.toExist();
  });

  it("shows the state of a check that failed outright, as 確認できません", async () => {
    await openIcloud([first], rejects("資格情報の読み取りに失敗"));
    await waitForText("#icloud-accounts .status", "確認できません");
    await expect($("#icloud-accounts .item-meta")).toHaveText("資格情報の読み取りに失敗");
  });

  it("adds an account: sends the address and password, empties both fields, disables the form with a spinner meanwhile, and draws the row as connected", async () => {
    await openIcloud([]);
    const add = await mock("icloud_add_account", holds);
    await addForm("hanako@icloud.com", "abcd-efgh-ijkl-mnop");
    expect(await waitForCalls(add)).toEqual([{ address: "hanako@icloud.com", password: "abcd-efgh-ijkl-mnop" }]);
    await expect($("#icloud-password")).toHaveValue("");
    await expect($("#icloud-address")).toBeDisabled();
    await expect($("#icloud-password")).toBeDisabled();
    await expect($("#icloud-add-button")).toBeDisabled();
    await expect($("#icloud-add-button .spin")).toExist();
    await expect($("#icloud-add-button")).toHaveText("追加中");
    await release(add, [first]);
    await waitForText("#icloud-accounts .item-name", first.address);
    await expect($("#icloud-accounts .status")).toHaveText("接続中");
    await expect($("#icloud-address")).toHaveValue("");
    await expect($("#icloud-address")).toBeEnabled();
    await expect($("#icloud-password")).toBeEnabled();
    await expect($("#icloud-add-button")).toBeEnabled();
    await expect($("#icloud-add-button .spin")).not.toExist();
    await expect($("#icloud-add-button")).toHaveText("追加");
    expect(await callsOf("icloud_check")).toEqual([]);
  });

  it("reads the list of mail again after an add, so the mail of the new account shows", async () => {
    await openIcloud([]);
    await waitForCount("#unread-threads li", 2);
    await mock("inbox", withIcloud());
    await mock("icloud_add_account", [first]);
    await addForm("hanako@icloud.com", "abcd-efgh-ijkl-mnop");
    await waitForCalls("inbox");
    await waitForCount("#unread-threads li", 3);
  });

  it("drops the rows of an unlinked account at once and reads the list again", async () => {
    await openIcloud([first], ok, withIcloud());
    await waitForCount("#unread-threads li", 3);
    await mock("icloud_remove_account", []);
    // The read of the list is held, so only what the unlink itself drew can be seen.
    await mock("inbox", holds);
    await unlinkOf(first.address).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await waitForCalls("inbox");
    await waitForCount("#unread-threads li", 2);
    await release("inbox", inbox());
    await waitForCount("#unread-threads li", 2);
  });

  it("shows the failure on a card and leaves the list, the address and an empty password field when iCloud refuses the login", async () => {
    await openIcloud([first]);
    await mock("icloud_add_account", rejects("メールアドレスか App 用パスワードが違います"));
    await addForm("taro@me.com", "wrong-wrong");
    await expect($(CARD)).toHaveText(expect.stringContaining("メールアドレスか App 用パスワードが違います"));
    expect(await textsOf("#icloud-accounts .item-name")).toEqual([first.address]);
    await expect($("#icloud-address")).toHaveValue("taro@me.com");
    await expect($("#icloud-password")).toHaveValue("");
    await expect($("#icloud-address")).toBeEnabled();
    await expect($("#icloud-password")).toBeEnabled();
    await expect($("#icloud-add-button")).toBeEnabled();
    await expect($("#icloud-add-button .spin")).not.toExist();
    await expect($("#icloud-add-button")).toHaveText("追加");
  });

  it("enters the password of an account again from 入れ直す: the address is put in the form, the password field has the focus, and the add makes the row connected", async () => {
    await openIcloud([first], lapsed);
    await waitForText("#icloud-accounts .status", "入れ直しが必要");
    // A script click: the click of WebDriver moves the focus to the button after the handler ran, which a press of the mouse does not.
    await browser.execute(() => (document.querySelector("#icloud-accounts .text-btn") as HTMLElement).click());
    await expect($("#icloud-address")).toHaveValue(first.address);
    expect(await browser.execute(() => document.activeElement?.id)).toBe("icloud-password");
    const add = await mock("icloud_add_account", [first]);
    await $("#icloud-password").setValue("new-new-new-new");
    await $("#icloud-add-button").click();
    expect(await waitForCalls(add)).toEqual([{ address: first.address, password: "new-new-new-new" }]);
    await waitForText("#icloud-accounts .status", "接続中");
    await expect($("#icloud-accounts").$("button=入れ直す")).not.toExist();
    expect(await textsOf("#icloud-accounts .item-name")).toEqual([first.address]);
  });

  it("asks before unlinking: キャンセル sends nothing, 解除 calls icloud_remove_account with the address and draws the rest", async () => {
    await openIcloud([first, second]);
    await waitForText("#icloud-accounts .status", "接続中");
    const remove = await mock("icloud_remove_account", [second]);
    await unlinkOf(first.address).click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toHaveText(expect.stringContaining("App 用パスワードをつなぎAIから削除します。iCloud のメールは残ります。"));
    await dialog.$("button=キャンセル").click();
    await expect(dialog).not.toBeDisplayed();
    expect(await callsOf(remove)).toEqual([]);
    await unlinkOf(first.address).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(remove)).toEqual([{ address: first.address }]);
    await waitForText("#icloud-accounts .item-name", second.address);
    expect(await textsOf("#icloud-accounts .item-name")).toEqual([second.address]);
  });

  it("shows a card and keeps the row when the removal fails", async () => {
    await openIcloud([first]);
    await waitForText("#icloud-accounts .status", "接続中");
    await mock("icloud_remove_account", rejects("資格情報の削除に失敗"));
    await unlinkOf(first.address).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("資格情報の削除に失敗"));
    expect(await textsOf("#icloud-accounts .item-name")).toEqual([first.address]);
  });

  it("draws the last answer of a read that was asked again, not the one that was overtaken", async () => {
    await openIcloud([first], holds);
    await waitForCalls("icloud_check");
    await mock("icloud_accounts", [second]);
    await mock("icloud_check", ok);
    await openTab("log");
    await openTab("icloud");
    await waitForText("#icloud-accounts .item-name", second.address);
    expect(await textsOf("#icloud-accounts .item-name")).toEqual([second.address]);
  });
});

describe("settings: tabs", () => {
  const tab = (name: Tab) => $(`#settings-tab-${name}`);
  const panel = (name: Tab) => $(`#settings-panel-${name}`);
  const selected = () => browser.execute(() => [...document.querySelectorAll('#settings-tabs [role="tab"]')].filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.id));
  const pressKey = (key: "ArrowUp" | "ArrowDown" | "Home" | "End" | "ArrowLeft" | "ArrowRight") =>
    browser.execute(
      (id, k) => {
        if (!window.__e2e_once__(id)) return;
        const current = document.querySelector('#settings-tabs [role="tab"][aria-selected="true"]')!;
        current.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
      },
      onceId(),
      key,
    );

  it("has the tabs in order, in a vertical tablist in the left side pane, each controlling the panel it names", async () => {
    await openSettings([]);
    await expect($("#settings-tabs")).toHaveAttribute("role", "tablist");
    await expect($("#settings-tabs")).toHaveAttribute("aria-orientation", "vertical");
    expect(await textsOf('#settings-tabs [role="tab"]')).toEqual(TABS.map(([, label]) => label));
    for (const [name] of TABS) {
      await expect(tab(name)).toHaveAttribute("aria-controls", `settings-panel-${name}`);
      await expect(panel(name)).toHaveAttribute("role", "tabpanel");
      await expect(panel(name)).toHaveAttribute("aria-labelledby", `settings-tab-${name}`);
    }
    const layout = await browser.execute(() => {
      const side = document.getElementById("settings-side")!.getBoundingClientRect();
      const main = document.getElementById("settings-main")!.getBoundingClientRect();
      const rects = [...document.querySelectorAll('#settings-tabs [role="tab"]')].map((el) => el.getBoundingClientRect());
      const stacked = rects.every((r, i) => i === 0 || r.top >= rects[i - 1]!.bottom - 1);
      return { sideLeftOfMain: side.right <= main.left + 1, stacked };
    });
    expect(layout).toEqual({ sideLeftOfMain: true, stacked: true });
  });

  it("opens on Google from the side menu and hides the other cards", async () => {
    await openSettings([]);
    expect(await selected()).toEqual(["settings-tab-google"]);
    await expect(panel("google")).toBeDisplayed();
    for (const [name] of TABS.filter(([n]) => n !== "google")) await expect(panel(name)).not.toBeDisplayed();
  });

  it("shows only the card of the pressed tab", async () => {
    await openSettings([]);
    // One script reads every card, so a press costs two WebDriver commands and not one lookup for each of the twelve cards (the lookups timed out under load).
    const shown = () =>
      browser.execute(() =>
        [...document.querySelectorAll('[role="tabpanel"][id^="settings-panel-"]')]
          .filter((p) => !(p as HTMLElement).hidden && getComputedStyle(p).display !== "none")
          .map((p) => p.id),
      );
    for (const [name] of TABS) {
      await openTab(name);
      expect(await selected()).toEqual([`settings-tab-${name}`]);
      expect(await shown()).toEqual([`settings-panel-${name}`]);
    }
  });

  it("moves to the next tab with the down arrow and the previous one with the up, from the last to the first and back, and Home/End to the ends", async () => {
    await openSettings([]);
    await pressKey("ArrowRight");
    expect(await selected()).toEqual(["settings-tab-google"]);
    await pressKey("ArrowDown");
    expect(await selected()).toEqual(["settings-tab-icloud"]);
    await expect(panel("icloud")).toBeDisplayed();
    await expect(panel("google")).not.toBeDisplayed();
    await pressKey("ArrowUp");
    await pressKey("ArrowUp");
    expect(await selected()).toEqual(["settings-tab-log"]);
    await expect(panel("log")).toBeDisplayed();
    await pressKey("ArrowDown");
    expect(await selected()).toEqual(["settings-tab-google"]);
    await pressKey("End");
    expect(await selected()).toEqual(["settings-tab-log"]);
    await pressKey("Home");
    expect(await selected()).toEqual(["settings-tab-google"]);
  });

  it("moves the focus to the neighbour tab along with the arrow key", async () => {
    await openSettings([]);
    const focused = () => browser.execute(() => document.activeElement?.id);
    await pressKey("ArrowDown");
    expect(await focused()).toBe("settings-tab-icloud");
    await pressKey("ArrowUp");
    await pressKey("ArrowUp");
    expect(await focused()).toBe("settings-tab-log");
  });

  it("opens the Claude tab in the AI settings pane from 設定を開く in the popup of a Claude tile", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeReady, ...withUsage });
    await $("#nav-orca").click();
    await tile().click();
    await $("#account-popup").$("button=設定を開く").click();
    await expect($("#ai-settings-pane")).toBeDisplayed();
    await expect($("#ai-settings-tab-claude")).toHaveAttribute("aria-selected", "true");
    await expect(panel("claude")).toBeDisplayed();
  });

  it("keeps a failure card when another tab is pressed", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, todo_settings_get: todoSettings({ todoistConnected: true }) });
    await $("#nav-settings").click();
    await openTab("todoist");
    await mock("todo_disconnect_provider", rejects("資格情報を消せません"));
    await $('button[aria-label="Todoist の接続を解除"]').click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await expect($(CARDS)).toBeDisplayed();
    await openTab("slack");
    await expect($(CARDS)).toBeDisplayed();
  });

  it("opens on Google again when the settings are left and entered from the side menu", async () => {
    await openSettings([], claudeReady, "slack");
    await $("#nav-mail").click();
    await $("#nav-settings").click();
    expect(await selected()).toEqual(["settings-tab-google"]);
  });

  it("closes an open ? hint when a tab is pressed", async () => {
    await openSettings([], claudeReady, "claude");
    await $("#claude-help").click();
    await expect($('[role="dialog"][aria-label="Claude の使い方"]')).toBeDisplayed();
    await openTab("usage");
    await expect($('[role="dialog"][aria-label="Claude の使い方"]')).not.toExist();
  });

  it("keeps the side pane in view while a long card scrolls in the right pane, and shows a card from its top when its tab is pressed again", async () => {
    const workspaces = Array.from({ length: 24 }, (_, i) => ({ teamId: `T${i}`, team: `Team ${i}`, user: "alice", url: `https://team-${i}.slack.com/` }));
    await boot({ inbox: inbox(), slack_load: { workspaces }, slack_check: checked([]), claude_status: claudeMissing });
    await $("#nav-settings").click();
    await openTab("slack");
    await waitForCount("#slack-workspaces .item", workspaces.length);
    const scrolled = await browser.execute(() => {
      const main = document.getElementById("settings-main")!;
      main.scrollTop = 400;
      return main.scrollTop;
    });
    expect(scrolled).toBeGreaterThan(0);
    const edges = () =>
      browser.execute(() => {
        const settings = document.getElementById("settings")!.getBoundingClientRect();
        const side = document.getElementById("settings-side")!.getBoundingClientRect();
        const head = document.getElementById("settings-head")!.getBoundingClientRect();
        const tabs = document.getElementById("settings-tabs")!.getBoundingClientRect();
        return { headTop: Math.round(head.top - settings.top), tabsInside: tabs.top >= head.bottom - 1 && tabs.bottom <= side.bottom + 1 };
      });
    expect(await edges()).toEqual({ headTop: 0, tabsInside: true });
    await expect($("#settings h1")).toBeDisplayed();
    await expect(tab("slack")).toBeDisplayed();
    await openTab("slack");
    expect(await browser.execute(() => document.getElementById("settings-main")!.scrollTop)).toBe(0);
  });
});

describe("settings: Slack channels kept off the list", () => {
  const rows = () => textsOf("#slack-hidden .item");

  it("lists them after the connection card with a dot in the workspace's color, #channel, the workspace name and a count, and the channel's ID when its name is not known", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), slack_hidden_list: [hiddenChannel("C0123ABCD", "general"), hiddenChannel("C9ZZ", "C9ZZ")], claude_status: claudeMissing });
    await $("#nav-settings").click();
    await openTab("slack");
    await waitForCount("#slack-hidden .item", 2);
    await expect($("#settings-panel-slack .card:nth-of-type(2) h2")).toHaveText("一覧に出さないチャンネル");
    await expect($("#slack-hidden-count")).toHaveText("2 件");
    expect(await rows()).toEqual(["#generalExample Team戻す", "C9ZZExample Team戻す"]);
    const dots = await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#slack-hidden .hidden-dot")].map((d) => d.style.background));
    expect(dots.every((d) => d !== "")).toBe(true);
    await expect($('button[aria-label="#general を一覧に戻す"]')).toExist();
    await expect($('button[aria-label="C9ZZ を一覧に戻す"]')).toExist();
  });

  it("puts a channel back with 戻す: slack_unhide_channel is called with its IDs and the card is read again", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), slack_hidden_list: [hiddenChannel("C0123ABCD", "general"), hiddenChannel("C2", "random")], claude_status: claudeMissing });
    await $("#nav-settings").click();
    await openTab("slack");
    await waitForCount("#slack-hidden .item", 2);
    const [unhide] = await mocks({ slack_unhide_channel: true, slack_hidden_list: [hiddenChannel("C2", "random")], slack_timeline: timeline([]) });
    await $('button[aria-label="#general を一覧に戻す"]').click();
    expect(await waitForCalls(unhide)).toEqual([{ teamId: "T1", channel: "C0123ABCD" }]);
    expect(await waitForCalls("slack_timeline")).toEqual([{ cached: true }]);
    await browser.pause(300);
    expect(await callsOf("slack_timeline")).toEqual([{ cached: true }]);
    await waitForCount("#slack-hidden .item", 1);
    await expect($("#slack-hidden-count")).toHaveText("1 件");
  });

  it("says there are none, with a count of 0", async () => {
    await openSettings([], claudeMissing, "slack");
    await expect($("#slack-hidden .card-empty")).toHaveText("一覧に出さないチャンネルはありません");
    await expect($("#slack-hidden-count")).toHaveText("0 件");
  });
});

describe("settings: log (the ログ tab, A-3, A-28)", () => {
  const cells = () => browser.execute(() => [...document.querySelectorAll("#log-body tbody tr")].map((tr) => [...tr.children].map((c) => c.textContent?.trim() ?? "")));
  const pressed = () => browser.execute(() => [...document.querySelectorAll(".log-filters button")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent));
  const lines = [
    logLine("2026-11-14T13:00:55.000Z", "error", "メール", "アーカイブできませんでした: Gmail が 500 を返しました"),
    logLine("2026-11-14T13:00:41.000Z", "warn", "Orca 端末", "入力したターミナルは表示されていないため、送りませんでした"),
    logLine("2026-11-14T12:58:10.000Z", "warn", "Slack", "一覧を読めませんでした。2 分後に読み直します"),
    logLine("2026-11-14T12:52:03.000Z", "info", "Orca", "接続先につながりました"),
  ];

  async function openLog(read: unknown = lines, fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, log_read: read, ...fixtures });
    await $("#nav-settings").click();
    await openTab("log");
  }

  it("reads the log only when the tab is shown, and again each time it is shown", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, log_read: lines });
    await $("#nav-settings").click();
    await browser.pause(300);
    expect(await callsOf("log_read")).toEqual([]);
    await openTab("log");
    await waitForCalls("log_read");
    await openTab("google");
    await openTab("log");
    expect((await waitForCalls("log_read", 2)).length).toBe(2);
  });

  it("puts the tab after フォント and draws the lines in the order Rust answered, under 時刻, 重さ, 場所 and 内容", async () => {
    await openLog();
    await waitForCount("#log-body tbody tr", 4);
    expect(await textsOf("#log-body thead th")).toEqual(["時刻", "重さ", "場所", "内容"]);
    const rows = await cells();
    expect(rows.map((r) => r.slice(1))).toEqual([
      ["エラー", "メール", "アーカイブできませんでした: Gmail が 500 を返しました"],
      ["警告", "Orca 端末", "入力したターミナルは表示されていないため、送りませんでした"],
      ["警告", "Slack", "一覧を読めませんでした。2 分後に読み直します"],
      ["情報", "Orca", "接続先につながりました"],
    ]);
    expect(rows.map((r) => r[0]!.slice(-2))).toEqual(["55", "41", "10", "03"]);
    for (const r of rows) expect(r[0]).toMatch(/^\d\d\/\d\d \d\d:\d\d:\d\d$/);
    expect(await browser.execute(() => [...document.querySelectorAll("#log-body tbody tr")].map((tr) => tr.className))).toEqual(["log-row error", "log-row warn", "log-row warn", "log-row info"]);
  });

  it("shows every line to start with, and only the errors or only the warnings with エラー and 警告, and every line again with すべて", async () => {
    await openLog();
    await waitForCount("#log-body tbody tr", 4);
    expect(await pressed()).toEqual(["すべて"]);
    await $("#log-filter-error").click();
    expect(await pressed()).toEqual(["エラー"]);
    expect((await cells()).map((r) => r[1])).toEqual(["エラー"]);
    await $("#log-filter-warn").click();
    expect(await pressed()).toEqual(["警告"]);
    expect((await cells()).map((r) => r[2])).toEqual(["Orca 端末", "Slack"]);
    await $("#log-filter-all").click();
    expect(await pressed()).toEqual(["すべて"]);
    await waitForCount("#log-body tbody tr", 4);
  });

  it("says there is no log, and has nothing to copy, when no line is shown", async () => {
    await openLog([]);
    await expect($("#log-body .card-empty")).toHaveText("ログはありません");
    await expect($("#log-body table")).not.toExist();
    await expect($("#log-copy")).toBeDisabled();
    await openLog([lines[3]]);
    await waitForCount("#log-body tbody tr", 1);
    await expect($("#log-copy")).toBeEnabled();
    await $("#log-filter-error").click();
    await expect($("#log-body .card-empty")).toHaveText("ログはありません");
    await expect($("#log-copy")).toBeDisabled();
  });

  it("copies the lines that are shown, one a line, with the time as the file holds it, and not the others", async () => {
    await openLog();
    await waitForCount("#log-body tbody tr", 4);
    await stubClipboard();
    await $("#log-filter-warn").click();
    await $("#log-copy").click();
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the clipboard was never written" });
    expect(await copiedTexts()).toEqual([
      "2026-11-14T13:00:41.000Z\t警告\tOrca 端末\t入力したターミナルは表示されていないため、送りませんでした\n2026-11-14T12:58:10.000Z\t警告\tSlack\t一覧を読めませんでした。2 分後に読み直します",
    ]);
    await $("#log-filter-all").click();
    await $("#log-copy").click();
    await browser.waitUntil(async () => (await copiedTexts()).length === 2, { timeoutMsg: "the clipboard was never written" });
    expect(((await copiedTexts())[1] as string).split("\n").length).toBe(4);
  });

  it("opens the folder with フォルダを開く", async () => {
    await openLog();
    await mock("log_open_folder", null);
    await $("#log-open-folder").click();
    expect((await waitForCalls("log_open_folder")).length).toBe(1);
    await expect($(CARDS)).not.toExist();
  });

  it("shows the message when the folder cannot be opened", async () => {
    await openLog();
    await mock("log_open_folder", rejects("/example/config を開けません"));
    await $("#log-open-folder").click();
    await expect($(CARD)).toHaveText("/example/config を開けません");
  });

  it("writes the message to the log when the log cannot be read, and shows no table", async () => {
    await openLog(rejects("app-log.jsonl を読めません"));
    await waitForLog("app-log.jsonl を読めません");
    await expect($("#log-body table")).not.toExist();
  });

  it("draws the log read again when the tab is shown again", async () => {
    await openLog();
    await waitForCount("#log-body tbody tr", 4);
    await mock("log_read", [lines[0]]);
    await openTab("google");
    await openTab("log");
    await waitForCount("#log-body tbody tr", 1);
  });
});

describe("settings: Antigravity (A-53)", () => {
  const openAntigravity = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeReady, ...fixtures });
    expect(await callsOf("antigravity_status")).toEqual([]);
    await openTab("antigravity");
  };

  it("shows the connection card with installed status, version and path, and refreshes on 確認する", async () => {
    await openAntigravity({
      antigravity_status: { installed: true, path: "/opt/homebrew/bin/agy", version: "agy 1.2.3" },
    });
    await waitForCalls("antigravity_status");
    expect(await textsOf("#settings-panel-antigravity > .card .card-head h2")).toEqual(["Antigravity の接続"]);
    await expect($("#antigravity-items .item-name")).toHaveText("Antigravity CLI");
    await expect($("#antigravity-items .status.ok")).toHaveText("利用可能");
    await expect($("#antigravity-items .item-meta")).toHaveText("agy 1.2.3 ・ /opt/homebrew/bin/agy");

    const recheck = await mock("antigravity_status", holds);
    await $("#antigravity-recheck").click();
    await waitForCalls(recheck);
    await expect($("#antigravity-recheck")).toBeDisabled();
    await expect($("#antigravity-items .status")).toHaveText("確認中");
    await release(recheck, { installed: true, path: "/usr/local/bin/agy", version: "agy 1.3.0" });
    await expect($("#antigravity-recheck")).toBeEnabled();
    await expect($("#antigravity-items .status.ok")).toHaveText("利用可能");
    await expect($("#antigravity-items .item-meta")).toHaveText("agy 1.3.0 ・ /usr/local/bin/agy");
  });

  it("shows 未インストール when agy is not installed, and opens the ? hint popup", async () => {
    await openAntigravity({
      antigravity_status: { installed: false, path: null, version: null },
    });
    await waitForCalls("antigravity_status");
    await expect($("#antigravity-items .status.off")).toHaveText("未インストール");
    await expect($("#antigravity-items .item-meta")).toHaveText("agy が見つかりません");

    await $("#antigravity-help").click();
    const pop = $('.pop[role="dialog"]');
    await expect(pop).toBeDisplayed();
    await expect(pop).toHaveText(expect.stringContaining("Antigravity の設定方法"));
    await expect(pop).toHaveText(expect.stringContaining("agy"));
  });
});
