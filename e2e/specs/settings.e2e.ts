import type { AiUsageAll } from "../../ts/bindings/AiUsageAll";
import type { NotionAccount } from "../../ts/bindings/NotionAccount";
import type { SentryConnection } from "../../ts/bindings/SentryConnection";
import { typeIn } from "../orca-support";
import { account, boot, thread, copiedTexts, logLine, skill, stubClipboard, checked, chooseAppearance, chooseOption, fire, fontSettings, formationConsent, chooseTheme, hiddenChannel, huge, image, claudeKeyReady, claudeLoggedOut, claudeMissing, claudeReady, claudeSettings, connection, count, emitEvent, holds, inbox, mock, note, PNG, rejects, onceId, release, sendClaudeCode, sendClaudeCodeAttach, slackLoad, socketStatus, workspace, terminalThemes, textsOf, timeline, todoData, todoPrompt, waitForCalls, waitForCount, waitForText, weekOfToday, callsOf, CARD, CARDS, waitForLog } from "../support";

type Tab = "google" | "icloud" | "calendar" | "todoist" | "slack" | "notion" | "claude" | "antigravity" | "skill" | "plugins" | "orca" | "menu" | "font" | "update" | "log";

// Presses a tab of the settings screen.
const openTab = (tab: Tab) => $(`#settings-tab-${tab}`).click();

// A-48 (#1763, #1810): the one Claude account that `claudeReady` names, so that its row in the Orca list dock can show the login dot (`loginDot`).
const usageOfClaude: AiUsageAll = {
  claudeAccounts: [{ accountUuid: "u1", email: "claude@example.com", plan: "Max", profiles: ["work"], usedPercent: 42, resetsAt: Math.floor(Date.now() / 1000) + 3 * 24 * 3600, machines: ["my-mac"] }],
  antigravity: null,
};
const withUsage = { ai_usage_all: usageOfClaude };
const tile = () => $(".ai-tile");
const loginDot = () => $(".ai-tile .ai-login");

// The app with one Slack workspace whose token `slack_check` judges as given, and the settings screen open on `tab` (it opens on Google). `extra` adds answers to the fixtures.
async function openSettings(missingScopes: string[], claude: unknown = claudeMissing, tab: Tab = "google", extra: Record<string, unknown> = {}) {
  await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked(missingScopes), claude_status: claude, ...extra });
  await $("#nav-settings").click();
  await expect($("#settings")).toBeDisplayed();
  if (tab !== "google") await openTab(tab);
}

const TABS: [Tab, string][] = [["google", "Google"], ["icloud", "iCloud"], ["calendar", "カレンダー"], ["todoist", "Todoist"], ["slack", "Slack"], ["notion", "Notion"], ["claude", "Claude"], ["antigravity", "Antigravity"], ["skill", "スキル"], ["plugins", "Plugins"], ["orca", "開発"], ["menu", "メニュー"], ["font", "フォント"], ["update", "アップデート"], ["log", "ログ"]];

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
    // No account is left, yet the settings screen stays; switching to the mail screen shows the login screen (#1904).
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
    // The card follows the iCloud card, the tab after Google (A-3).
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
    // Only the weeks are dropped: the calendar lists are not asked for again.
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

describe("settings: Todoist", () => {
  const unlink = () => $('button[aria-label="Todoist の接続を解除"]');
  const openTodoistSettings = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await expect($("#settings")).toBeDisplayed();
    await openTab("todoist");
  };

  it("shows the card between カレンダー and Slack, connected with a button to unlink and no token form", async () => {
    await openTodoistSettings({ todoist_connected: true });
    await expect($("#todoist-items .item-name")).toHaveText("Todoist");
    await expect($("#todoist-items .status")).toHaveText("接続済み");
    await expect($("#todoist-items .status")).toHaveElementClass("ok");
    await expect(unlink()).toExist();
    await expect($("#todoist-add")).not.toBeDisplayed();
    expect(
      await browser.execute(() => {
        const card = document.getElementById("todoist-items")!.closest(".card")!;
        return [card.previousElementSibling!.contains(document.getElementById("calendar-items")), card.nextElementSibling!.contains(document.getElementById("slack-workspaces"))];
      }),
    ).toEqual([true, true]);
  });

  it("says 未接続, with no unlink button and the token form shown, when there is no token", async () => {
    await openTodoistSettings({ todoist_connected: false });
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($("#todoist-items .status")).toHaveElementClass("off");
    await expect($("#todoist-items .item-meta")).toHaveText("");
    await expect($("#todoist-items button")).not.toExist();
    await expect($("#todoist-add")).toBeDisplayed();
    await expect($("#todoist-token-input")).toHaveAttribute("type", "password");
  });

  it("opens the setup hint with the steps and storage note from ?", async () => {
    await openTodoistSettings({ todoist_connected: false });
    await $("#todoist-help").click();
    const hint = $('[role="dialog"][aria-label="Todoist の接続方法"]');
    await expect(hint).toBeDisplayed();
    expect(await hint.$$("li").map((li) => li.getText())).toEqual([
      "Todoist の設定の「連携」で、個人 API トークンを表示する",
      "トークンを下の欄に貼って「追加」を押す",
    ]);
    await expect(hint.$(".foot")).toHaveText(expect.stringContaining("トークンは OS の資格情報の保管場所に入れ、画面には出しません"));
  });

  it("saves a valid token, clears the input at once, marks the card 接続済み, hides the form and updates the Todo count even after countOff", async () => {
    await openTodoistSettings({ todoist_connected: false, todoist_load: null });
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
    await openTodoistSettings({ todoist_connected: false, todoist_load: null });
    await waitForCalls("todoist_load");
    const save = await mock("todoist_save_token", null);
    const load = await mock("todoist_load", null);
    const disconnect = await mock("todoist_disconnect", null);
    await $("#todoist-token-input").setValue("bad-token");
    await $("#todoist-add-button").click();
    expect(await waitForCalls(save)).toEqual([{ token: "bad-token" }]);
    expect(await waitForCalls(load)).toEqual([{ withDone: true }]);
    expect(await waitForCalls(disconnect)).toEqual([null]);
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($("#todoist-add")).toBeDisplayed();
    await expect($(CARD)).toHaveText(expect.stringContaining("トークンを確認できませんでした。もう一度入力してください"));
  });

  it("keeps the saved token and marks 接続済み with a failure card when todoist_load fails with a network error", async () => {
    await openTodoistSettings({ todoist_connected: false, todoist_load: null });
    await waitForCalls("todoist_load");
    const save = await mock("todoist_save_token", null);
    const load = await mock("todoist_load", rejects("ネットワークに接続できません"));
    const disconnect = await mock("todoist_disconnect", null);
    await $("#todoist-token-input").setValue("good-token-offline");
    await $("#todoist-add-button").click();
    expect(await waitForCalls(save)).toEqual([{ token: "good-token-offline" }]);
    expect(await waitForCalls(load)).toEqual([{ withDone: true }]);
    await expect($("#todoist-items .status")).toHaveText("接続済み");
    await expect($("#todoist-add")).not.toBeDisplayed();
    await expect($(CARD)).toHaveText(expect.stringContaining("ネットワークに接続できません"));
    expect(await callsOf(disconnect)).toEqual([]);
  });

  it("asks before disconnecting: キャンセル sends nothing, 解除 calls todoist_disconnect, the row becomes 未接続 and the Todo count goes", async () => {
    await openTodoistSettings({ todoist_connected: true, todoist_load: todoData() });
    await waitForText("#nav-todo .nav-count", "1");
    const disconnect = await mock("todoist_disconnect", null);
    // With no token, Todoist has nothing to load.
    await mock("todoist_load", null);

    await unlink().click();
    const dialog = $('[role="alertdialog"]');
    await expect(dialog).toBeDisplayed();
    await expect(dialog).toHaveText(expect.stringContaining("Todoist のタスクは残ります"));
    await dialog.$("button=キャンセル").click();
    await expect(dialog).not.toExist();
    expect(await callsOf(disconnect)).toHaveLength(0);

    await unlink().click();
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(disconnect)).toEqual([null]);
    await expect($("#todoist-items .status")).toHaveText("未接続");
    await expect($("#todoist-items button")).not.toExist();
    await expect($("#nav-todo .nav-count")).not.toBeDisplayed();
  });

  it("shows the error and keeps the row when the token cannot be removed", async () => {
    await openTodoistSettings({ todoist_connected: true });
    await mock("todoist_disconnect", rejects("資格情報を消せません"));
    await unlink().click();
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
    // Nothing to fix in a pane: the label is no button.
    await expect($("#slack-workspaces button.status")).not.toExist();
  });

  it("lists the optional scopes (users:read, files:read, channels:write, groups:write, emoji:read, reactions:write, usergroups:read) with the other scopes in the setup hint", async () => {
    await openSettings([], claudeMissing, "slack");
    await $("#slack-help").click();
    const scopes = await $$('[role="dialog"][aria-label="Slack の接続方法"] .scopes code').map((code) => code.getText());
    expect(scopes).toEqual(["chat:write", "channels:read", "groups:read", "channels:history", "groups:history", "im:history", "mpim:history", "users:read", "files:read", "channels:write", "groups:write", "im:read", "mpim:read", "im:write", "mpim:write", "emoji:read", "reactions:write", "usergroups:read"]);
    // The sentence on the optional scopes names it as well, outside the list.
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
  // The workspace's row of the card, and the label of its state.
  const label = () => $("#slack-socket-items .status");
  const tokenField = () => $("#slack-socket-token");

  it("shows 未登録 for a workspace with no App-Level Token, with no button to delete one", async () => {
    await openSettings([], claudeMissing, "slack");
    await expect($("#slack-socket-items .item-name")).toHaveText("Example Team");
    await expect(label()).toHaveText("未登録");
    await expect(label()).toHaveElementClass("off");
    await expect($("#slack-socket-items .item-meta")).toHaveText("未登録の間は、2 分ごとに読み直します");
    await expect($("#slack-socket-items button")).not.toExist();
    // The field takes the token without showing it.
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

  it("keeps the 4 cards of the tab in one tab panel: connection, model and effort, prompt, AI usage", async () => {
    await openSettings([], claudeReady, "claude");
    await expect($("#settings-panel-claude")).toHaveAttribute("role", "tabpanel");
    expect(await textsOf("#settings-panel-claude > .card .card-head h2")).toEqual(["Claude", "モデルと effort", "プロンプト", "AI 使用量"]);
    await expect($("#settings-panel-claude > .card:nth-child(1) #claude-items")).toExist();
    await expect($("#settings-panel-claude > .card:nth-child(2) #claude-models")).toExist();
    await expect($("#settings-panel-claude > .card:nth-child(3) #claude-prompt")).toExist();
    await expect($("#settings-panel-claude > .card:nth-child(4) #claude-ai-usage")).toExist();
    await expect($("#claude-recheck")).toBeDisplayed();
    await expect($("#claude-help")).toBeDisplayed();
  });

  it("loads the per-PC AI usage launchd switches on tab show, toggles local and remote PCs with ai_usage_launchd_set and refreshes ai_usage_all, and reverts on failure", async () => {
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
    await $("#nav-settings").click();
    expect(await callsOf("ai_usage_launchd_list")).toEqual([]);
    await openTab("claude");
    await waitForCalls("ai_usage_launchd_list");
    expect(await textsOf("#claude-ai-usage .item-name")).toEqual(["my-mac", "PC 1", "PC 2"]);
    expect(await textsOf("#claude-ai-usage .item-meta.warn")).toEqual(["接続できません"]);

    const localSw = $('#claude-ai-usage button.switch[data-ai-usage-env="local"]');
    const remoteSw = $('#claude-ai-usage button.switch[data-ai-usage-env="remote:PC 1"]');
    const errSw = $('#claude-ai-usage button.switch[data-ai-usage-env="remote:PC 2"]');
    await expect(localSw).toHaveAttribute("role", "switch");
    await expect(localSw).toHaveAttribute("aria-checked", "true");
    await expect(localSw).toBeEnabled();
    await expect(remoteSw).toHaveAttribute("aria-checked", "false");
    await expect(remoteSw).toBeEnabled();
    await expect(errSw).toHaveAttribute("aria-checked", "false");
    await expect(errSw).toBeDisabled();

    const set = await mock("ai_usage_launchd_set", holds);
    const usage = await mock("ai_usage_all", { claudeAccounts: [], antigravity: null });
    await localSw.click();
    expect(await waitForCalls(set)).toEqual([{ environment: null, enabled: false }]);
    await expect(localSw).toBeDisabled();
    await expect(localSw).toHaveAttribute("aria-checked", "false");
    await release(set, false);
    await expect(localSw).toBeEnabled();
    await expect(localSw).toHaveAttribute("aria-checked", "false");
    await waitForCalls(usage);

    const setRemote = await mock("ai_usage_launchd_set", true);
    const usage2 = await mock("ai_usage_all", { claudeAccounts: [], antigravity: null });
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
    await waitForCount("#claude-models select", 6);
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

describe("settings: Claude API key", () => {
  const row = (n: number) => $(`#claude-items .item:nth-child(${n})`);
  const radio = (n: number) => row(n).$('input[type="radio"]');
  const key = "sk-ant-api03-example";
  const keyReady = { state: "ready", workspaceId: "wrkspc_01" } as const;
  // The app with the key stored (and the subscription in use unless `method` says otherwise), settings open on the Claude tab.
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
    // No address is logged in with a key: the tile stays, and carries no dot.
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
    // The press checked the radio of the row; the redraw sets it back to the method really in use.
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
    // The usable state could not be read either: Claude counts as failed.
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
    // The key is in use: no address is logged in, so the tile loses its dot and stays.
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
    const save = await mock("claude_key_save", { logoutError: null });
    const method = await mock("claude_method_set", null);
    await mock("claude_connection", connection("subscription", claudeReady, { state: "ready", workspaceId: "wrkspc_02" }));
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
    // The field stays open after a refusal; closing it and opening it again with 貼り直す changes what a save does.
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
    const set = await mock("claude_method_set", null);
    await mock("claude_key_delete", null);
    await mock("claude_connection", connection("subscription", claudeReady, keyReady));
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
    ["orcaHandoff", "Orca に渡す要約", "Orca に渡すペインで、渡す内容を要約するとき"],
  ];
  const selectOf = (purpose: Purpose, kind: "model" | "effort") => $(`#claude-models select[data-purpose="${purpose}"][data-kind="${kind}"]`);
  // Sets a select as the user does (value, then change); the real WebView's select popup is not driven.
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
    it(`has its own card with the defaults selected for the three purposes, while Claude is ${state}`, async () => {
      await openSettings([], status, "claude");
      await expect($("#claude-models")).toBeDisplayed();
      await expect($("#claude-prompt .item-name")).toHaveText("Todo の要約プロンプト");
      expect(await drawnSelects()).toBe(6);
      for (const [purpose] of PURPOSES) {
        await expect(selectOf(purpose, "model")).toHaveValue("sonnet");
        await expect(selectOf(purpose, "effort")).toHaveValue("medium");
      }
    });
  }

  it("names the three purposes in order, each with where it is used, and labels its selects", async () => {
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
    expect(wrapped).toEqual([false, false, false]);
  });

  it("shows the saved model and effort of each purpose", async () => {
    await boot({
      inbox: inbox(),
      slack_load: slackLoad,
      slack_check: checked([]),
      claude_model_settings: {
        slackSummary: { model: "opus", effort: "xhigh" },
        mailSummary: { model: "haiku", effort: "low" },
        orcaHandoff: { model: "opus", effort: "low" },
      },
    });
    await $("#nav-settings").click();
    await openTab("claude");
    await expect(selectOf("slackSummary", "model")).toHaveValue("opus");
    await expect(selectOf("slackSummary", "effort")).toHaveValue("xhigh");
    await expect(selectOf("mailSummary", "model")).toHaveValue("haiku");
    await expect(selectOf("mailSummary", "effort")).toHaveValue("low");
    await expect(selectOf("orcaHandoff", "model")).toHaveValue("opus");
    await expect(selectOf("orcaHandoff", "effort")).toHaveValue("low");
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
    // The other purposes keep their own effort.
    await expect(selectOf("orcaHandoff", "effort")).toHaveValue("medium");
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
    await expect(selectOf("orcaHandoff", "effort")).toBeEnabled();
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
          orcaHandoff: { model: "sonnet", effort: "xhigh" },
        },
      });
      await $("#nav-settings").click();
      await openTab("claude");
      await expect(selectOf("slackSummary", "effort")).toHaveAttribute("data-effort", "low");
      await expect(selectOf("mailSummary", "effort")).toHaveAttribute("data-effort", "medium");
      await expect(selectOf("orcaHandoff", "effort")).toHaveAttribute("data-effort", "xhigh");
      // The model selects carry none.
      await expect(selectOf("slackSummary", "model")).not.toHaveAttribute("data-effort");
      // A change is followed at once, while the save is still on its way.
      const save = await mock("claude_model_settings_save", holds);
      await choose("slackSummary", "effort", "max");
      await waitForCalls(save);
      await expect(selectOf("slackSummary", "effort")).toHaveAttribute("data-effort", "max");
      await release(save, { ...claudeSettings, slackSummary: { model: "sonnet", effort: "max" } });
      await expect(selectOf("slackSummary", "effort")).toHaveAttribute("data-effort", "max");
      // A failed save puts the value, and its mark, back.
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
          orcaHandoff: { model: "sonnet", effort: "high" },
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
      expect(seen.size).toBe(3);
      // xhigh differs from the three above.
      const save = await mock("claude_model_settings_save", { ...claudeSettings, orcaHandoff: { model: "sonnet", effort: "xhigh" } });
      await choose("orcaHandoff", "effort", "xhigh");
      await waitForCalls(save);
      seen.add(`${(await background("orcaHandoff")).value}/${(await colorOf("orcaHandoff")).value}`);
      expect(seen.size).toBe(4);
    });
  });

  it("says in the ? hint that each of the three Claude calls has its own setting", async () => {
    await openSettings([], claudeReady, "claude");
    await $("#claude-help").click();
    await expect($('[role="dialog"][aria-label="Claude の使い方"] .foot')).toHaveText(
      expect.stringContaining("Slack の要約、メールの要約、Orca に渡す要約のそれぞれに選べます"),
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

describe("settings: update", () => {
  const openUpdate = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), ...fixtures });
    await $("#nav-settings").click();
    await expect($("#settings")).toBeDisplayed();
    await openTab("update");
  };
  const status = () => $("#update-items .status");
  const modeButton = (label: string) => $("#update-items").$(`button=${label}`);

  it("shows the running version from app_info and that this is the latest", async () => {
    await openUpdate({ app_info: { version: "0.15.0", updatable: true } });
    await expect($("#update-items .item-name")).toHaveText("v0.15.0");
    await expect(status()).toHaveText("最新");
  });

  it("says a newer version is out while the mode is manual, and replaced once the mode is auto", async () => {
    await openUpdate({ update_mode: "manual", check_update: { version: "9.9.9", installed: false } });
    await expect(status()).toHaveText("v9.9.9 があります");
    expect(await callsOf("install_update")).toEqual([]);
    await openUpdate({ update_mode: "auto", check_update: { version: "9.9.9", installed: false } });
    await expect(status()).toHaveText("再起動で v9.9.9 になります");
  });

  it("shows the version and 対応していません without checking where the app cannot update itself", async () => {
    await openUpdate({ app_info: { version: "0.15.0", updatable: false } });
    await expect($("#update-items .item-name")).toHaveText("v0.15.0");
    await expect(status()).toHaveText("対応していません");
    await expect($("#update-recheck")).toBeDisabled();
    expect(await callsOf("check_update")).toEqual([]);
  });

  it("saves the mode with set_update_mode, and marks the chosen one", async () => {
    await openUpdate({ update_mode: "manual" });
    await expect(modeButton("手動")).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton("自動")).toHaveAttribute("aria-pressed", "false");
    const save = await mock("set_update_mode", null);
    await modeButton("自動").click();
    expect(await waitForCalls(save)).toEqual([{ mode: "auto" }]);
    await expect(modeButton("自動")).toHaveAttribute("aria-pressed", "true");
    await modeButton("手動").click();
    expect(await waitForCalls(save, 2)).toEqual([{ mode: "auto" }, { mode: "manual" }]);
    await expect(modeButton("手動")).toHaveAttribute("aria-pressed", "true");
  });

  it("replaces a newer version found earlier as soon as the mode becomes auto", async () => {
    await openUpdate({ update_mode: "manual", check_update: { version: "9.9.9", installed: false } });
    await expect(status()).toHaveText("v9.9.9 があります");
    const install = await mock("install_update", null);
    await modeButton("自動").click();
    expect(await waitForCalls(install)).toEqual([null]);
    await expect(status()).toHaveText("再起動で v9.9.9 になります");
  });

  it("checks again on 今すぐ確認, and redraws the card and the popup", async () => {
    await openUpdate();
    await expect(status()).toHaveText("最新");
    await expect($("#update-pop")).not.toBeDisplayed();
    await expect($("#update-items").$("button=更新して再起動")).not.toExist();
    const check = await mock("check_update", { version: "9.9.9", installed: false });
    await $("#update-recheck").click();
    expect(await waitForCalls(check)).toEqual([null]);
    await expect(status()).toHaveText("v9.9.9 があります");
    await expect($("#update-pop-title")).toHaveText("v9.9.9 があります");
  });

  it("has the same button as the popup in the card, which waits while it works, and still shows after あとで", async () => {
    await openUpdate({ update_mode: "manual", check_update: { version: "9.9.9", installed: false } });
    await expect(status()).toHaveText("v9.9.9 があります");
    await $("#update-later").click();
    await expect($("#update-pop")).not.toBeDisplayed();
    const button = $("#update-items").$("button=更新して再起動");
    await expect(button).toHaveElementClass("primary");
    const install = await mock("install_update", holds);
    const restart = await mock("restart_app", null);
    await button.click();
    await waitForCalls(install);
    await expect($("#update-items").$("button=更新して再起動")).toBeDisabled();
    await release(install, null);
    expect(await waitForCalls(restart)).toEqual([null]);
    expect(await callsOf(install)).toEqual([null]);
  });

  it("names the button 再起動 in the card once the app is replaced", async () => {
    await openUpdate({ update_mode: "auto", check_update: { version: "9.9.9", installed: false } });
    await expect(status()).toHaveText("再起動で v9.9.9 になります");
    const restart = await mock("restart_app", null);
    await $("#update-items").$("button=再起動").click();
    expect(await waitForCalls(restart)).toEqual([null]);
  });
});

// A-37 (#893): the PCs that the owner agreed to put tsunagiai-mcp on, in the Orca tab.
describe("settings: the PCs with the server of the orchestration (the Orca tab)", () => {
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
    const reason = "環境「mac-studio」には、フォーメーション（won-1）が残っています。削除してから取り消してください";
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

// A-12: the card 「このマシンの Orca」 of the 開発 tab: the pairing link that Orca makes for "This computer".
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
  // The app with `fixtures` added, and the settings screen open on the Orca tab.
  async function openOrcaTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("orca");
    await expect($("#settings-panel-orca")).toBeDisplayed();
  }

  const names = (id: string) => textsOf(`#${id} option`);
  // The background, the text color and the number of colors of the swatch in the row of `slot`.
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

// A-18: the editor card, below the card of the colors. Rust brings the value into 100 to 3000 ms in steps of 100 (unit tests); here the field shows what Rust answers, and sends what was typed.
describe("settings: editor (the Orca tab, A-18)", () => {
  async function openOrcaTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("orca");
    await expect($("#settings-panel-orca")).toBeDisplayed();
  }

  // Types `text` into the field and commits it, as the user does (value, then change).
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

// A-20: the Font tab. Rust brings every value into its range and checks the family against the Mac's (unit tests); here the selects show what Rust answers, send what was chosen, and the screens take the choice at once.
describe("settings: fonts (the Font tab, A-20)", () => {
  async function openFontTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("font");
    await expect($("#settings-panel-font")).toBeDisplayed();
  }

  // The computed font of the root of a screen: the size and the first family.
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
  // The body of a text mail (`.plain`: the mail screen's family, else Gmail's, M-2), and the code in a popup.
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
    // A family and a size for every row, but the monospace text: it has a family only.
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
  });

  it("draws a plain button of the screen with the family and size chosen too", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, font_settings: fontSettings({ calendar: { family: "Menlo", size: 21 } }) });
    // 11px of its own, times 21 / 14.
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
    // The body of a text mail takes the family chosen for the mail screen in place of Gmail's.
    expect(await plainFamily()).toContain("Hiragino Sans");
    expect(await plainFamily()).not.toContain("Arial");
    // The other screens keep the system's.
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
    // #cal-title is 20px of its own: 20 * 21 / 14.
    expect(before).toBe(20);
    expect(await browser.execute(() => getComputedStyle(document.getElementById("cal-title")!).fontSize)).toBe("30px");
    expect((await fontOf("#mail-area")).size).toBe("14px");
  });

  it("chooses the list and the work space of Todo apart", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ todoList: { family: "Menlo", size: 18 } }));
    await chooseOption("font-todo-list-size", "18");
    expect(await waitForCalls(set)).toEqual([{ area: "todoList", family: null, size: 18 }]);
    await browser.waitUntil(async () => (await fontOf("#projects")).size === "18px", { timeoutMsg: "the list never took the size" });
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
    // The first family of the app, and the monospace stack as it was.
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
    // A place at the system's family follows it; a place with a family of its own keeps it.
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
    // The hint of a row (12px of its own) is outside the places: 12 * 21 / 14.
    expect(await browser.execute(() => getComputedStyle(document.querySelector("#font-items .item-meta")!).fontSize)).toBe("18px");
    // The places keep their own sizes: the first 14 px, and the one chosen.
    for (const selector of ["#mail-area", "#calendar", "#projects", "#todo-body", "#orca-list", "#orca-work", "#orca-files"]) expect((await fontOf(selector)).size).toBe("14px");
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
    // The list of projects keeps its own.
    expect((await fontOf("#orca-list")).size).toBe("14px");
    expect((await fontOf("#orca-list")).family).not.toContain("Menlo");
    // The file pane's heading is 12px of its own: 12 * 21 / 14.
    expect(await browser.execute(() => getComputedStyle(document.getElementById("orca-files-title")!).fontSize)).toBe("18px");
  });

  it("sends the family of the monospace text with no size that counts, and puts it in front of the stacks", async () => {
    await openFontTab();
    const set = await mock("font_settings_set", fontSettings({ mono: { family: "Menlo", size: 14 } }));
    await chooseOption("font-mono-family", "family:Menlo");
    expect(await waitForCalls(set)).toEqual([{ area: "mono", family: "Menlo", size: 14 }]);
    await browser.waitUntil(async () => (await rootVar("--ff-mono")) !== "", { timeoutMsg: "the monospace never took the family" });
    expect(await rootVar("--ff-mono")).toBe('"Menlo",');
    // The text of a mail is not a monospace stack: it keeps Gmail's family.
    expect(await plainFamily()).toBe("Arial, Helvetica, sans-serif");
    expect(await codeFamily()).toBe("Menlo, ui-monospace, monospace");
    // Nothing else takes it, and no size is set for it.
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
  const FIRST: Entry[] = [["mail", true], ["calendar", true], ["todo", true], ["slack", true], ["orca", true], ["database", true]];
  // Slack, the inbox, the database and Todo are on, the calendar and 開発 are off.
  const SAVED: Entry[] = [["slack", true], ["mail", true], ["database", true], ["calendar", false], ["todo", true], ["orca", false]];

  async function openMenuTab(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, ...fixtures });
    await $("#nav-settings").click();
    await openTab("menu");
    await expect($("#settings-panel-menu")).toBeDisplayed();
  }

  // What each row shows, top to bottom: the screen, the name, the key, the switch (null when there is none), and whether the row is dimmed.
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
  // The sidebar's shown buttons above the bottom group, top to bottom, with the key each carries.
  const sidebar = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#sidebar > .nav-item")].filter((e) => e.offsetParent !== null).map((e) => [e.id, e.dataset.shortcut]),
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
    await waitForCount("#menu-items .menu-row", 6);
    expect(await rows()).toEqual([
      { screen: "slack", name: "Slack", key: "⌘1", on: "true", dimmed: false },
      { screen: "mail", name: "受信トレイ", key: "⌘2", on: null, dimmed: false },
      { screen: "database", name: "データベース", key: "⌘3", on: "true", dimmed: false },
      { screen: "calendar", name: "カレンダー", key: "—", on: "false", dimmed: true },
      { screen: "todo", name: "Todo", key: "⌘4", on: "true", dimmed: false },
      { screen: "orca", name: "開発", key: "—", on: "false", dimmed: true },
    ]);
    // The inbox has no switch, and says it is always shown.
    await expect($('#menu-items [data-screen="mail"] .menu-always')).toHaveText("常に表示");
    expect(await count("#menu-items .switch")).toBe(5);
    expect(await count("#menu-items .menu-icon svg")).toBe(6);
    expect(await callsOf("side_menu_settings_set")).toEqual([]);
  });

  it("saves the whole list in the new order when a row is dragged, and the sidebar and the keys follow", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 6);
    const saved = list(["slack", true], ["mail", true], ["calendar", true], ["todo", true], ["orca", true], ["database", true]);
    const set = await mock("side_menu_settings_set", saved);
    await drag("slack", "mail", "before");
    expect(await waitForCalls(set)).toEqual([{ items: saved.items }]);
    await browser.waitUntil(async () => (await order()).join() === "slack,mail,calendar,todo,orca,database");
    expect((await rows()).map((r) => r.key)).toEqual(["⌘1", "⌘2", "⌘3", "⌘4", "⌘5", "⌘6"]);
    expect(await sidebar()).toEqual([["nav-slack", "⌘1"], ["nav-mail", "⌘2"], ["nav-calendar", "⌘3"], ["nav-todo", "⌘4"], ["nav-orca", "⌘5"], ["nav-database", "⌘6"]]);
  });

  it("drags a row to the end of the list, and keeps each row's switch as it was", async () => {
    await openMenuTab({ side_menu_settings: list(...SAVED) });
    await waitForCount("#menu-items .menu-row", 6);
    const saved = list(["mail", true], ["database", true], ["calendar", false], ["todo", true], ["orca", false], ["slack", true]);
    const set = await mock("side_menu_settings_set", saved);
    await drag("slack", "orca", "after");
    expect(await waitForCalls(set)).toEqual([{ items: saved.items }]);
    await browser.waitUntil(async () => (await sidebar()).map(([id]) => id).join() === "nav-mail,nav-database,nav-todo,nav-slack");
    expect((await rows()).map((r) => r.key)).toEqual(["⌘1", "⌘2", "—", "⌘3", "—", "⌘4"]);
  });

  it("saves nothing for a drop where the row was, and for an Escape", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 6);
    const set = await mock("side_menu_settings_set", list(...FIRST));
    // Released on its own row: the order is the same.
    await drag("todo", "todo", "before");
    // Moved, then Escape: the rows are as saved.
    await drag("todo", "mail", "before", false);
    await browser.waitUntil(async () => (await order())[0] === "todo");
    await browser.execute((once) => window.__e2e_once__(once) && document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), onceId());
    await browser.waitUntil(async () => (await order()).join() === "mail,calendar,todo,slack,orca,database");
    // The pointer released after that goes nowhere.
    await browser.execute((once) => window.__e2e_once__(once) && document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 6 })), onceId());
    expect(await callsOf(set)).toEqual([]);
    expect(await order()).toEqual(["mail", "calendar", "todo", "slack", "orca", "database"]);
  });

  it("saves the list with the screen off when its switch is pressed, and the sidebar drops it and renumbers the keys", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 6);
    const saved = list(["mail", true], ["calendar", false], ["todo", true], ["slack", true], ["orca", true], ["database", true]);
    const set = await mock("side_menu_settings_set", saved);
    await sw("calendar").click();
    expect(await waitForCalls(set)).toEqual([{ items: saved.items }]);
    await browser.waitUntil(async () => (await rows())[1]!.dimmed);
    expect((await rows()).map((r) => [r.key, r.on])).toEqual([["⌘1", null], ["—", "false"], ["⌘2", "true"], ["⌘3", "true"], ["⌘4", "true"], ["⌘5", "true"]]);
    await expect($("#nav-calendar")).not.toBeDisplayed();
    expect(await sidebar()).toEqual([["nav-mail", "⌘1"], ["nav-todo", "⌘2"], ["nav-slack", "⌘3"], ["nav-orca", "⌘4"], ["nav-database", "⌘5"]]);
    await expect(sw("calendar")).toBeEnabled();
  });

  it("saves the list with the screen on when the switch of an off screen is pressed", async () => {
    await openMenuTab({ side_menu_settings: list(...SAVED) });
    await waitForCount("#menu-items .menu-row", 6);
    const saved = list(["slack", true], ["mail", true], ["database", true], ["calendar", true], ["todo", true], ["orca", false]);
    const set = await mock("side_menu_settings_set", saved);
    await sw("calendar").click();
    expect(await waitForCalls(set)).toEqual([{ items: saved.items }]);
    await browser.waitUntil(async () => (await rows())[3]!.key === "⌘4");
    await expect($("#nav-calendar")).toBeDisplayed();
    expect((await rows()).map((r) => r.key)).toEqual(["⌘1", "⌘2", "⌘3", "⌘4", "⌘5", "—"]);
    expect(await sidebar()).toEqual([["nav-slack", "⌘1"], ["nav-mail", "⌘2"], ["nav-database", "⌘3"], ["nav-calendar", "⌘4"], ["nav-todo", "⌘5"]]);
  });

  it("shows the message of a failed save of a switch, and puts the rows and the sidebar back as saved", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 6);
    const set = await mock("side_menu_settings_set", rejects("side-menu.json を書けません"));
    await sw("todo").click();
    await waitForCalls(set);
    await expect($(CARD)).toHaveText("side-menu.json を書けません");
    await browser.waitUntil(async () => (await rows())[2]!.on === "true");
    expect((await rows()).map((r) => [r.dimmed, r.key])).toEqual([[false, "⌘1"], [false, "⌘2"], [false, "⌘3"], [false, "⌘4"], [false, "⌘5"], [false, "⌘6"]]);
    await expect($("#nav-todo")).toBeDisplayed();
    await expect(sw("todo")).toBeEnabled();
  });

  it("shows the message of a failed save of a drag, and puts the rows back in the saved order", async () => {
    await openMenuTab();
    await waitForCount("#menu-items .menu-row", 6);
    const set = await mock("side_menu_settings_set", rejects("side-menu.json を書けません"));
    await drag("database", "mail", "before");
    await waitForCalls(set);
    await expect($(CARD)).toHaveText("side-menu.json を書けません");
    await browser.waitUntil(async () => (await order()).join() === "mail,calendar,todo,slack,orca,database");
    expect((await sidebar()).map(([id]) => id)).toEqual(["nav-mail", "nav-calendar", "nav-todo", "nav-slack", "nav-orca", "nav-database"]);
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
  // The list of mail as the inbox gives it with an iCloud thread of `first` added to the Google ones.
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
    // The password leaves the field when it is read, before iCloud has answered.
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
    // The login just accepted needs no second login to draw the state.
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
  // Up, down, Home or End pressed on the selected tab, as the key event the app listens for.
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

  it("opens the Claude tab from 設定を開く in the popup of a Claude tile", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeReady, ...withUsage });
    await $("#nav-orca").click();
    await tile().click();
    await $("#account-popup").$("button=設定を開く").click();
    await expect($("#settings")).toBeDisplayed();
    expect(await selected()).toEqual(["settings-tab-claude"]);
    await expect(panel("claude")).toBeDisplayed();
  });

  it("keeps a failure card when another tab is pressed", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, todoist_connected: true });
    await $("#nav-settings").click();
    await openTab("todoist");
    await mock("todoist_disconnect", rejects("資格情報を消せません"));
    await $('button[aria-label="Todoist の接続を解除"]').click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await expect($(CARDS)).toBeDisplayed();
    await openTab("slack");
    await expect($(CARDS)).toBeDisplayed();
  });

  it("opens on Google again when the settings are left and entered from the side menu", async () => {
    await openSettings([], claudeReady, "claude");
    await $("#nav-mail").click();
    await $("#nav-settings").click();
    expect(await selected()).toEqual(["settings-tab-google"]);
  });

  it("closes an open ? hint when a tab is pressed", async () => {
    await openSettings([], claudeReady, "claude");
    await $("#claude-help").click();
    await expect($('[role="dialog"][aria-label="Claude の使い方"]')).toBeDisplayed();
    await openTab("slack");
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

  it("puts the dot on the update tab only while a newer version is out", async () => {
    await boot({ inbox: inbox(), update_mode: "manual", check_update: { version: "9.9.9", installed: false } });
    await $("#nav-settings").click();
    await waitForText("#update-items .status", "v9.9.9 があります");
    await expect($("#settings-tab-update .tab-dot")).toBeDisplayed();
    expect(await browser.execute(() => document.querySelectorAll("#settings-tabs .tab-dot:not([hidden])").length)).toBe(1);
    await boot({ inbox: inbox() });
    await $("#nav-settings").click();
    await waitForCalls("check_update");
    await waitForText("#update-items .status", "最新");
    await expect($("#settings-tab-update .tab-dot")).not.toBeDisplayed();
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
    const unhide = await mock("slack_unhide_channel", true);
    await mock("slack_hidden_list", [hiddenChannel("C2", "random")]);
    await mock("slack_timeline", timeline([]));
    await $('button[aria-label="#general を一覧に戻す"]').click();
    expect(await waitForCalls(unhide)).toEqual([{ teamId: "T1", channel: "C0123ABCD" }]);
    // The Slack list is made again from Rust's cache, with no read of Slack.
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

describe("settings: skills (the スキル tab, A-32)", () => {
  const rows = () => textsOf("#skill-list .plugin-row");
  const row = (n: number) => $(`#skill-list .plugin-item:nth-child(${n}) .plugin-row`);
  const tabs = () => textsOf("#skill-tabs .plugin-tab-title");
  const term = "#skill-term";
  const termInput = "#skill-term .orca-term-box:not([hidden]) .xterm-helper-textarea";
  const entry = (name: string, folder = false) => ({ name, folder });
  const fileText = (content: string, signature = "sig-1", language = "markdown", crlf = false) => ({ content, crlf, signature, language });

  // The app with the skills `list` and the スキル tab open.
  async function openSkills(list = [skill("alpha"), skill("beta", "ベータ")], fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, skills_list: list, ...fixtures });
    await $("#nav-settings").click();
    await openTab("skill");
  }

  const pickAddAgent = async (label: string) => {
    await $("#skill-tab-add").click();
    await $('.menu[role="menu"]').waitForDisplayed();
    await $(".menu").$(`button=${label}`).click();
  };

  it("fills the right pane as a frameless 3-pane layout with resize bars and drag regions", async () => {
    await openSkills();
    await waitForCount("#skill-list .plugin-row", 2);
    await expect($("#settings-panel-skill")).not.toHaveElementClass("card");
    await expect($("#settings-panel-skill .card-head")).not.toExist();
    await expect($("#settings-main")).toHaveElementClass("settings-main-full");
    await expect($("#settings-panel-skill .plugins-side-head")).toHaveAttribute("data-tauri-drag-region", "deep");
    await expect($("#settings-panel-skill .plugin-tabbar")).toHaveAttribute("data-tauri-drag-region");
    await expect($("#skill-side-split")).toHaveAttribute("role", "separator");
    await expect($("#skill-side-split")).toHaveAttribute("aria-orientation", "vertical");
    await expect($("#skill-files-split")).toHaveAttribute("role", "separator");
    await expect($("#skill-files-split")).toHaveAttribute("aria-orientation", "vertical");
    const geometry = await browser.execute(() => {
      const r = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const main = r("#settings-main");
      const panel = r("#settings-panel-skill");
      const side = r("#settings-panel-skill .skill-side");
      const splitL = r("#skill-side-split");
      const work = r("#settings-panel-skill .plugins-main");
      const splitR = r("#skill-files-split");
      const files = r("#skill-files");
      return {
        fillsWidth: Math.abs(panel.width - main.width) <= 1,
        fillsHeight: Math.abs(panel.height - main.height) <= 1,
        order: side.right <= splitL.left + 1 && splitL.right <= work.left + 1 && work.right <= splitR.left + 1 && splitR.right <= files.left + 1,
      };
    });
    expect(geometry.fillsWidth).toBe(true);
    expect(geometry.fillsHeight).toBe(true);
    expect(geometry.order).toBe(true);
    await openTab("google");
    await expect($("#settings-main")).not.toHaveElementClass("settings-main-full");
  });

  it("reads the skills only when the tab is shown, and again each time it is shown", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, skills_list: [skill("alpha")] });
    await $("#nav-settings").click();
    await openTab("claude");
    await browser.pause(300);
    expect(await callsOf("skills_list")).toEqual([]);
    await openTab("skill");
    await waitForCalls("skills_list");
    await openTab("google");
    await openTab("skill");
    expect((await waitForCalls("skills_list", 2)).length).toBe(2);
  });

  it("lists the skills and starts no PTY until one is clicked", async () => {
    await openSkills();
    await waitForCount("#skill-list .plugin-row", 2);
    expect(await rows()).toEqual(["alpha", "ベータbeta"]);
    expect(await count("#skill-list [aria-current='true']")).toBe(0);
    expect(await tabs()).toEqual([]);
    await expect($("#skill-tab-add")).toBeDisabled();
    await expect($("#skill-files")).toExist();
    await browser.pause(300);
    expect(await callsOf("claude_code_start")).toEqual([]);
  });

  it("says there are none when no skill is saved, and writes a failed read to the log", async () => {
    await openSkills([]);
    await expect($("#skill-list .plugin-empty")).toHaveText("スキルはまだありません");
    await openSkills([], { skills_list: rejects("スキルを読めません") });
    await waitForLog("スキルを読めません");
    await expect($(CARDS)).not.toExist();
  });

  it("starts Claude Code in the clicked skill folder in auto mode with built-in tools", async () => {
    await openSkills();
    await waitForCount("#skill-list .plugin-row", 2);
    await row(2).click();
    await expect(row(2)).toHaveAttribute("aria-current", "true");
    await expect(row(1)).toHaveAttribute("aria-current", "false");
    const [start] = await waitForCalls("claude_code_start");
    expect(start).toMatchObject({ id: "skill:beta/1", builtinTools: true, permissionMode: "auto", agent: "claude", skill: null, prompt: null });
    expect((start as { viewport: { cols: number } }).viewport.cols).toBeGreaterThan(20);
    expect(await tabs()).toEqual(["Claude Code"]);
    await expect($(`${term}.claude-code-pane`)).toBeDisplayed();
    await expect($("#skill-tab-add")).toBeEnabled();
  });

  it("adds a tab via the plus menu, launches Claude or Antigravity, and hides Antigravity when unavailable", async () => {
    await openSkills(undefined, { plugin_agents_available: { claude: true, agy: true } });
    await waitForCount("#skill-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    await $("#skill-tab-add").click();
    await $('.menu[role="menu"]').waitForDisplayed();
    expect(await textsOf('.menu [role="menuitem"]')).toEqual(["Claude を起動（auto）", "Antigravity を起動"]);
    await $(".menu").$("button=Claude を起動（auto）").click();
    const starts = await waitForCalls("claude_code_start", 2);
    expect(starts.map((s) => (s as { id: string }).id)).toEqual(["skill:alpha/1", "skill:alpha/2"]);
    expect(starts[1]).toMatchObject({ id: "skill:alpha/2", builtinTools: true, permissionMode: "auto", agent: "claude" });
    expect(await tabs()).toEqual(["Claude Code", "Claude Code 2"]);
    await pickAddAgent("Antigravity を起動");
    const starts3 = await waitForCalls("claude_code_start", 3);
    expect(starts3[2]).toMatchObject({ id: "skill:alpha/3", builtinTools: true, permissionMode: "auto", agent: "agy" });
    expect(await tabs()).toEqual(["Claude Code", "Claude Code 2", "Antigravity"]);

    await openSkills(undefined, { plugin_agents_available: { claude: true, agy: false } });
    await waitForCount("#skill-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    await $("#skill-tab-add").click();
    await $('.menu[role="menu"]').waitForDisplayed();
    expect(await textsOf('.menu [role="menuitem"]')).toEqual(["Claude を起動（auto）"]);
  });

  it("closes a tab on ✕ and keeps processes running when switching tabs", async () => {
    await openSkills();
    await waitForCount("#skill-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    await pickAddAgent("Claude を起動（auto）");
    await waitForCalls("claude_code_start", 2);
    const close = await mock("claude_code_close", null);
    await $("#skill-tabs .plugin-tab:nth-child(2) .plugin-tab-close").click();
    expect(await waitForCalls(close)).toEqual([{ id: "skill:alpha/2", launch: 1 }]);
    expect(await tabs()).toEqual(["Claude Code"]);

    await openTab("google");
    await expect($(term)).not.toBeDisplayed();
    await openTab("skill");
    await expect($(`${term}.claude-code-pane`)).toBeDisplayed();
    await browser.pause(300);
    expect((await callsOf("claude_code_start")).length).toBe(2);
  });

  it("creates a new skill inline with no placeholder, selects it, and shows a failed create on a card", async () => {
    await openSkills([skill("alpha")]);
    await waitForCount("#skill-list .plugin-row", 1);
    await expect($("#skill-new-row")).not.toBeDisplayed();
    await expect($("#skill-new-name")).not.toHaveAttribute("placeholder");
    await $("#skill-new").click();
    await expect($("#skill-new-row")).toBeDisplayed();
    const create = await mock("skill_create", skill("gamma"));
    await mock("skills_list", [skill("alpha"), skill("gamma")]);
    await $("#skill-new-name").setValue("gamma");
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ name: "gamma" }]);
    await waitForCount("#skill-list .plugin-row", 2);
    await expect($("#skill-new-row")).not.toBeDisplayed();
    await expect(row(2)).toHaveAttribute("aria-current", "true");
    const [start] = await waitForCalls("claude_code_start");
    expect(start).toMatchObject({ id: "skill:gamma/1", builtinTools: true, permissionMode: "auto" });

    await $("#skill-new").click();
    await mock("skill_create", rejects("スキル「gamma」はもうあります"));
    await $("#skill-new-name").setValue("gamma");
    await browser.keys("Enter");
    await expect($(CARD)).toHaveText("スキル「gamma」はもうあります");
    await browser.keys("Escape");
    await expect($("#skill-new-row")).not.toBeDisplayed();
  });

  it("shows the file tree, opens a file in CodeMirror, and saves on Cmd+S", async () => {
    const files = await openSkills([skill("alpha")], {
      skill_files: [entry("refs", true), entry("SKILL.md")],
      skill_file_read: fileText("# Alpha\n", "sig-a"),
    });
    void files;
    await waitForCount("#skill-list .plugin-row", 1);
    await row(1).click();
    await waitForCount("#skill-tree .plugin-file", 2);
    await expect($("#skill-files-path")).toHaveText("~/.local/share/tsunagiai/skills/alpha");
    expect(await textsOf("#skill-tree .plugin-file-name")).toEqual(["refs", "SKILL.md"]);
    const read = await mock("skill_file_read", fileText("# Alpha\n", "sig-a"));
    await browser.execute(() => {
      document.querySelector('#skill-tree .plugin-file[data-path="SKILL.md"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    });
    expect(await waitForCalls(read)).toEqual([{ folder: "alpha", path: "SKILL.md" }]);
    await expect($("#skill-editors .plugin-edit-body .cm-content")).toBeDisplayed();
    expect(await tabs()).toEqual(["Claude Code", "SKILL.md"]);
    const write = await mock("skill_file_write", { state: "saved", signature: "sig-b" });
    await $("#skill-editors .plugin-edit-body .cm-content").click();
    await browser.keys(["x"]);
    await waitForCount("#skill-tabs .plugin-tab-dirty", 1);
    await browser.execute((id) => window.__e2e_once__(id) && document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true })), onceId());
    const [saved] = await waitForCalls(write);
    expect(saved).toMatchObject({ folder: "alpha", path: "SKILL.md", crlf: false, signature: "sig-a" });
    await waitForCount("#skill-tabs .plugin-tab-dirty", 0);
  });

  it("attaches a file pasted on a skill terminal via skill_attach_file", async () => {
    await openSkills([skill("alpha")]);
    await waitForCount("#skill-list .plugin-row", 1);
    await row(1).click();
    await waitForCalls("claude_code_start");
    // Enable bracketed paste in the terminal so image paste wraps with ESC[200~ ... ESC[201~.
    await sendClaudeCode({ kind: "output", data: "\x1b[?2004h" });
    const attach = await mock("skill_attach_file", { text: "/tmp/skill-drops/alpha/shot.png ", bracketed: true });
    const input = await mock("claude_code_input", null);
    await browser.execute((sel) => {
      const target = document.querySelector(sel)!;
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" }));
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, termInput);
    const [req] = await waitForCalls(attach);
    expect(req).toMatchObject({ folder: "alpha", name: "shot.png" });
    const [sent] = await waitForCalls(input);
    expect(sent).toMatchObject({ id: "skill:alpha/1", text: "\x1b[200~/tmp/skill-drops/alpha/shot.png \x1b[201~" });
  });

  // #1786: restores running skill PTY tabs from the daemon and reattaches instead of starting anew.
  it("restores running skill tabs from claude_code_list and reattaches via claude_code_attach", async () => {
    await openSkills([skill("alpha"), skill("beta")], {
      plugin_agents_available: { claude: true, agy: true },
      claude_code_list: [
        { id: "skill:alpha/3", agent: "agy", launch: 2, startedAt: Date.now() - 10_000 },
        { id: "skill:alpha/2", agent: "claude", launch: 1, startedAt: Date.now() - 20_000 },
      ],
    });
    await waitForCount("#skill-list .plugin-row", 2);
    expect(await callsOf("claude_code_start")).toEqual([]);
    expect(await callsOf("claude_code_attach")).toEqual([]);

    await row(1).click();
    const [attach1] = await waitForCalls("claude_code_attach", 1);
    expect(attach1).toMatchObject({ id: "skill:alpha/2" });
    expect(await callsOf("claude_code_start")).toEqual([]);
    expect(await tabs()).toEqual(["Claude Code", "Antigravity"]);

    await sendClaudeCodeAttach({ kind: "output", data: "skill scrollback\r\n" }, 0);
    await sendClaudeCodeAttach({ kind: "output", data: "skill live line" }, 0);
    await waitForText(`${term} .xterm-rows`, "skill scrollback");
    await waitForText(`${term} .xterm-rows`, "skill live line");

    // Switching to the second restored tab also reattaches without starting anew.
    await $("#skill-tabs .plugin-tab:nth-child(2) .plugin-tab-btn").click();
    const attachCalls = await waitForCalls("claude_code_attach", 2);
    expect(attachCalls[1]).toMatchObject({ id: "skill:alpha/3" });
    expect(await callsOf("claude_code_start")).toEqual([]);

    // Adding a new tab starts from max restored index + 1 (skill:alpha/4).
    await pickAddAgent("Claude を起動（auto）");
    const [start] = await waitForCalls("claude_code_start", 1);
    expect(start).toMatchObject({ id: "skill:alpha/4", agent: "claude" });
    expect(await tabs()).toEqual(["Claude Code", "Antigravity", "Claude Code 2"]);
  });
});

describe("settings: log (the ログ tab, A-3, A-28)", () => {
  // The lines the table shows: the cells of each row.
  const cells = () => browser.execute(() => [...document.querySelectorAll("#log-body tbody tr")].map((tr) => [...tr.children].map((c) => c.textContent?.trim() ?? "")));
  const pressed = () => browser.execute(() => [...document.querySelectorAll(".log-filters button")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent));
  const lines = [
    logLine("2026-11-14T13:00:55.000Z", "error", "メール", "アーカイブできませんでした: Gmail が 500 を返しました"),
    logLine("2026-11-14T13:00:41.000Z", "warn", "Orca 端末", "入力したターミナルは表示されていないため、送りませんでした"),
    logLine("2026-11-14T12:58:10.000Z", "warn", "Slack", "一覧を読めませんでした。2 分後に読み直します"),
    logLine("2026-11-14T12:52:03.000Z", "info", "Orca", "接続先につながりました"),
  ];

  // The app with the log `read` answers and the ログ tab open.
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

  it("puts the tab after アップデート and draws the lines in the order Rust answered, under 時刻, 重さ, 場所 and 内容", async () => {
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

describe("settings: plugins (the Plugins tab, A-51)", () => {
  // A plugin as `plugins_list` answers it.
  const plugin = (folder: string, skills: string[] = [], name = folder) => ({ folder, name, path: `~/.local/share/tsunagiai/plugins/${folder}`, skills });
  const rows = () => textsOf("#plugin-list .plugin-row");
  const row = (n: number) => $(`#plugin-list .plugin-item:nth-child(${n}) .plugin-row`);
  const tabs = () => textsOf("#plugin-tabs .plugin-tab-title");
  const term = "#plugin-term";

  // The app with the plugins `list` and the Plugins tab open.
  async function openPlugins(list = [plugin("alpha", ["review", "design"]), plugin("beta", [], "client-b")], fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, plugins_list: list, ...fixtures });
    await $("#nav-settings").click();
    await openTab("plugins");
  }

  it("fills the right pane as a frameless 3-pane layout with resize bars", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await expect($("#settings-panel-plugins")).not.toHaveElementClass("card");
    await expect($("#settings-panel-plugins")).not.toHaveElementClass("plugins-card");
    await expect($("#settings-panel-plugins .card-head")).not.toExist();
    await expect($("#settings-main")).toHaveElementClass("settings-main-full");
    await expect($("#plugin-side-split")).toHaveAttribute("role", "separator");
    await expect($("#plugin-side-split")).toHaveAttribute("aria-orientation", "vertical");
    await expect($("#plugin-files-split")).toHaveAttribute("role", "separator");
    await expect($("#plugin-files-split")).toHaveAttribute("aria-orientation", "vertical");
    const geometry = await browser.execute(() => {
      const r = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const main = r("#settings-main");
      const panel = r("#settings-panel-plugins");
      const side = r("#settings-panel-plugins .plugins-side");
      const splitL = r("#plugin-side-split");
      const work = r("#settings-panel-plugins .plugins-main");
      const splitR = r("#plugin-files-split");
      const files = r("#plugin-files");
      return {
        fillsWidth: Math.abs(panel.width - main.width) <= 1,
        fillsHeight: Math.abs(panel.height - main.height) <= 1,
        order: side.right <= splitL.left + 1 && splitL.right <= work.left + 1 && work.right <= splitR.left + 1 && splitR.right <= files.left + 1,
        sideW: side.width,
        filesW: files.width,
      };
    });
    expect(geometry.fillsWidth).toBe(true);
    expect(geometry.fillsHeight).toBe(true);
    expect(geometry.order).toBe(true);
    await browser.execute((id) => window.__e2e_once__(id) && document.getElementById("plugin-side-split")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })), onceId());
    await browser.execute((id) => window.__e2e_once__(id) && document.getElementById("plugin-files-split")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })), onceId());
    const resized = await browser.execute(() => ({
      sideVal: document.getElementById("plugin-side-split")!.getAttribute("aria-valuenow"),
      filesVal: document.getElementById("plugin-files-split")!.getAttribute("aria-valuenow"),
      sideW: document.querySelector("#settings-panel-plugins .plugins-side")!.getBoundingClientRect().width,
      filesW: document.getElementById("plugin-files")!.getBoundingClientRect().width,
    }));
    expect(resized.sideVal).toBe("22");
    expect(resized.filesVal).toBe("24");
    expect(resized.sideW).toBeGreaterThan(geometry.sideW);
    expect(resized.filesW).toBeGreaterThan(geometry.filesW);
    await openTab("google");
    await expect($("#settings-main")).not.toHaveElementClass("settings-main-full");
  });

  it("reads the plugins only when the tab is shown, and again each time it is shown", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeMissing, plugins_list: [plugin("alpha")] });
    await $("#nav-settings").click();
    await openTab("claude");
    await browser.pause(300);
    expect(await callsOf("plugins_list")).toEqual([]);
    await openTab("plugins");
    await waitForCalls("plugins_list");
    await openTab("google");
    await openTab("plugins");
    expect((await waitForCalls("plugins_list", 2)).length).toBe(2);
  });

  it("lists each plugin by its name with its skills as plugin:skill under it, and starts no pane until one is pressed", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    expect(await rows()).toEqual(["alpha", "client-b"]);
    expect(await textsOf("#plugin-list .plugin-skill")).toEqual(["alpha:review", "alpha:design"]);
    expect(await count("#plugin-list [aria-current='true']")).toBe(0);
    expect(await tabs()).toEqual([]);
    await expect($("#plugin-tab-add")).toBeDisabled();
    await expect($("#plugin-files")).toExist();
    await browser.pause(300);
    expect(await callsOf("claude_code_start")).toEqual([]);
  });

  it("says there are none when the folder holds no plugin, and writes a failed read to the log", async () => {
    await openPlugins([]);
    await expect($("#plugin-list .plugin-empty")).toHaveText("プラグインはまだありません");
    await openPlugins([], { plugins_list: rejects("プラグインを読めません") });
    await waitForLog("プラグインを読めません");
    await expect($(CARDS)).not.toExist();
  });

  const pickAddAgent = async (label: string) => {
    await $("#plugin-tab-add").click();
    await $('.menu[role="menu"]').waitForDisplayed();
    await $(".menu").$(`button=${label}`).click();
  };

  it("starts Claude Code in the plugin pressed, with its own tools, the auto mode, no skill and no first instruction", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(2).click();
    await expect(row(2)).toHaveAttribute("aria-current", "true");
    await expect(row(1)).toHaveAttribute("aria-current", "false");
    const [start] = await waitForCalls("claude_code_start");
    expect(start).toMatchObject({ id: "plugin:beta/1", builtinTools: true, permissionMode: "auto", agent: "claude", skill: null, prompt: null });
    expect(((start as { viewport: { cols: number } }).viewport).cols).toBeGreaterThan(20);
    expect(await tabs()).toEqual(["Claude Code"]);
    await expect($(`${term}.claude-code-pane`)).toBeDisplayed();
    await expect($("#plugin-tab-add")).toBeEnabled();
  });

  it("adds a tab via the plus menu, launches Claude or Antigravity, and hides Antigravity when unavailable", async () => {
    await openPlugins(undefined, { plugin_agents_available: { claude: true, agy: true } });
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    await $("#plugin-tab-add").click();
    await $('.menu[role="menu"]').waitForDisplayed();
    expect(await textsOf('.menu [role="menuitem"]')).toEqual(["Claude を起動（auto）", "Antigravity を起動"]);
    await $(".menu").$("button=Claude を起動（auto）").click();
    const starts = await waitForCalls("claude_code_start", 2);
    expect(starts.map((s) => (s as { id: string }).id)).toEqual(["plugin:alpha/1", "plugin:alpha/2"]);
    expect(starts[1]).toMatchObject({ id: "plugin:alpha/2", builtinTools: true, permissionMode: "auto", agent: "claude" });
    expect(await tabs()).toEqual(["Claude Code", "Claude Code 2"]);
    await expect($("#plugin-tabs .plugin-tab:nth-child(2) .plugin-tab-btn")).toHaveAttribute("aria-selected", "true");
    // Launch Antigravity from the plus menu.
    await pickAddAgent("Antigravity を起動");
    const starts3 = await waitForCalls("claude_code_start", 3);
    expect(starts3[2]).toMatchObject({ id: "plugin:alpha/3", builtinTools: true, permissionMode: "auto", agent: "agy" });
    expect(await tabs()).toEqual(["Claude Code", "Claude Code 2", "Antigravity"]);
    await expect($("#plugin-tabs .plugin-tab:nth-child(3) .plugin-tab-btn")).toHaveAttribute("aria-selected", "true");
    // Switching back to an existing tab starts nothing new.
    await $("#plugin-tabs .plugin-tab:nth-child(1) .plugin-tab-btn").click();
    await expect($("#plugin-tabs .plugin-tab:nth-child(1) .plugin-tab-btn")).toHaveAttribute("aria-selected", "true");
    await browser.pause(500);
    expect((await callsOf("claude_code_start")).length).toBe(3);

    // When `agy` is unavailable on this Mac, Antigravity is hidden from the plus menu.
    await openPlugins(undefined, { plugin_agents_available: { claude: true, agy: false } });
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    await $("#plugin-tab-add").click();
    await $('.menu[role="menu"]').waitForDisplayed();
    expect(await textsOf('.menu [role="menuitem"]')).toEqual(["Claude を起動（auto）"]);
  });

  it("ends the process of a tab that is closed, and shows the tab next to it", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    await pickAddAgent("Claude を起動（auto）");
    await waitForCalls("claude_code_start", 2);
    const close = await mock("claude_code_close", null);
    await $("#plugin-tabs .plugin-tab:nth-child(2) .plugin-tab-close").click();
    expect(await waitForCalls(close)).toEqual([{ id: "plugin:alpha/2", launch: 1 }]);
    expect(await tabs()).toEqual(["Claude Code"]);
    await expect($("#plugin-tabs .plugin-tab-btn")).toHaveAttribute("aria-selected", "true");
    await expect($(`${term}.claude-code-pane`)).toBeDisplayed();
  });

  it("drops the tab of a process that ended by itself", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    await sendClaudeCode({ kind: "ended", message: "Claude Code が終わりました", clean: true });
    await waitForCount("#plugin-tabs .plugin-tab", 0);
  });

  it("keeps the tabs of each plugin, and a plugin that is pressed with no tab left opens its first again", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    await pickAddAgent("Claude を起動（auto）");
    await waitForCalls("claude_code_start", 2);
    await row(2).click();
    expect((await waitForCalls("claude_code_start", 3)).map((s) => (s as { id: string }).id)).toEqual(["plugin:alpha/1", "plugin:alpha/2", "plugin:beta/1"]);
    expect(await tabs()).toEqual(["Claude Code"]);
    await row(1).click();
    expect(await tabs()).toEqual(["Claude Code", "Claude Code 2"]);
    await browser.pause(500);
    expect((await callsOf("claude_code_start")).length).toBe(3);
    // The only tab closed: pressing the plugin opens a new first one (the next number).
    await row(2).click();
    await $("#plugin-tabs .plugin-tab-close").click();
    expect(await tabs()).toEqual([]);
    await row(2).click();
    expect((await waitForCalls("claude_code_start", 4)).map((s) => (s as { id: string }).id).at(-1)).toBe("plugin:beta/2");
  });

  it("hides the terminal while another tab is shown, and starts nothing again when the tab is shown again", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    const close = await mock("claude_code_close", null);
    await openTab("google");
    await expect($(term)).not.toBeDisplayed();
    await openTab("plugins");
    await expect($(`${term}.claude-code-pane`)).toBeDisplayed();
    expect(await tabs()).toEqual(["Claude Code"]);
    await browser.pause(500);
    expect((await callsOf("claude_code_start")).length).toBe(1);
    expect(await callsOf(close)).toEqual([]);
  });

  it("ends the panes of a plugin that is no longer in the folder when the list is read again", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(2).click();
    await waitForCalls("claude_code_start");
    await mock("plugins_list", [plugin("alpha", ["review", "design"])]);
    const close = await mock("claude_code_close", null);
    await openTab("google");
    await openTab("plugins");
    expect(await waitForCalls(close)).toEqual([{ id: "plugin:beta/1", launch: 1 }]);
    await waitForCount("#plugin-list .plugin-row", 1);
    expect(await tabs()).toEqual([]);
    await expect($("#plugin-tab-add")).toBeDisabled();
  });

  it("makes a plugin with the name typed, reads the list again and selects the new plugin", async () => {
    await openPlugins([plugin("alpha")]);
    await waitForCount("#plugin-list .plugin-row", 1);
    await expect($("#plugin-new-row")).not.toBeDisplayed();
    // The page's own click: the driver's click focuses the button after the handler, which takes the focus off the field.
    await browser.execute(() => {
      document.getElementById("plugin-new")!.click();
    });
    await expect($("#plugin-new-name")).toBeFocused();
    await expect($("#plugin-new-name")).not.toHaveAttribute("placeholder");
    const create = await mock("plugin_create", plugin("client-a"));
    await mock("plugins_list", [plugin("alpha"), plugin("client-a")]);
    await $("#plugin-new-name").setValue("client-a");
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ name: "client-a" }]);
    await waitForCount("#plugin-list .plugin-row", 2);
    await expect($("#plugin-new-row")).not.toBeDisplayed();
    await expect($("#plugin-new-name")).toHaveValue("");
    await expect(row(2)).toHaveAttribute("aria-current", "true");
    expect((await waitForCalls("claude_code_start")).map((s) => (s as { id: string }).id)).toEqual(["plugin:client-a/1"]);
  });

  it("shows the refusal of a name on a card and keeps the name typed", async () => {
    await openPlugins([plugin("alpha")]);
    await waitForCount("#plugin-list .plugin-row", 1);
    await $("#plugin-new").click();
    await mock("plugin_create", rejects("プラグイン「alpha」はもうあります"));
    await $("#plugin-new-name").setValue("alpha");
    await browser.keys("Enter");
    await expect($(CARD)).toHaveText("プラグイン「alpha」はもうあります");
    await expect($("#plugin-new-name")).toHaveValue("alpha");
    await expect($("#plugin-new-row")).toBeDisplayed();
    expect(await count("#plugin-list .plugin-row")).toBe(1);
  });

  it("makes nothing for an empty name, and Escape closes the field", async () => {
    await openPlugins([plugin("alpha")]);
    await $("#plugin-new").click();
    const create = await mock("plugin_create", plugin("x"));
    await browser.keys("Enter");
    await browser.pause(300);
    expect(await callsOf(create)).toEqual([]);
    await $("#plugin-new-name").setValue("abc");
    await browser.keys("Escape");
    await expect($("#plugin-new-row")).not.toBeDisplayed();
    await expect($("#plugin-new-name")).toHaveValue("");
  });

  // A-51 (#1537): the file tree at the right and the editors of its files in the tabs.
  const entry = (name: string, folder = false) => ({ name, folder });
  const TREE = { "": [entry(".claude-plugin", true), entry("skills", true), entry(".mcp.json"), entry("README.md")], skills: [entry("review", true)], "skills/review": [entry("SKILL.md")] };
  const names = () => textsOf("#plugin-tree .plugin-file-name");
  const treeRow = (path: string) => $(`#plugin-tree .plugin-file[data-path="${path}"]`);
  const text = (content: string, signature = "sig-1", language = "markdown") => ({ content, crlf: false, signature, language });
  const saved = (signature: string) => ({ state: "saved", signature });
  // The page's own double press: the driver's cannot be told from two presses in a row.
  const doublePress = (path: string) =>
    browser.execute((p) => {
      document.querySelector(`#plugin-tree .plugin-file[data-path="${p}"]`)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    }, path);
  // The text of the editor that is shown, all of it (the page draws only the lines near the window).
  const shownText = () =>
    browser.execute(() => {
      const dom = document.querySelector("#plugin-editors .plugin-edit:not([hidden]) .cm-editor");
      return window.__e2e_editors__.find((editor) => editor.dom === dom)?.text() ?? "";
    });
  const waitForShown = (content: string) => browser.waitUntil(async () => (await shownText()) === content, { timeoutMsg: `the editor never held ${JSON.stringify(content)}` });
  const COMMAND = "\u{E03D}";
  const tabClose = (n: number) => $(`#plugin-tabs .plugin-tab:nth-child(${n}) .plugin-tab-close`);

  // The app with the plugin alpha selected and its tree read.
  async function openTree(dirs: Record<string, unknown> = TREE) {
    await openPlugins([plugin("alpha", ["review"]), plugin("beta")], { plugin_dirs: dirs });
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCount("#plugin-tree .plugin-file", (dirs[""] as unknown[]).length);
  }

  // The app with README.md opened as a tab.
  async function openReadme(content = "# Readme\n") {
    await openTree();
    await mock("plugin_file_read", text(content));
    await doublePress("README.md");
    await waitForShown(content);
  }

  it("draws the tree of the plugin selected, with the path of its folder, and none before one is selected", async () => {
    await openPlugins([plugin("alpha"), plugin("beta")], { plugin_dirs: TREE });
    await waitForCount("#plugin-list .plugin-row", 2);
    expect(await count("#plugin-tree .plugin-file")).toBe(0);
    await expect($("#plugin-files-reload")).toBeDisabled();
    await row(1).click();
    await waitForCount("#plugin-tree .plugin-file", 4);
    expect(await names()).toEqual([".claude-plugin", "skills", ".mcp.json", "README.md"]);
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#plugin-tree .plugin-file")].map((r) => r.dataset.kind))).toEqual(["dir", "dir", "file", "file"]);
    expect(await textsOf("#plugin-files-path")).toEqual(["~/.local/share/tsunagiai/plugins/alpha"]);
    await expect($("#plugin-files-reload")).toBeEnabled();
    await expect($("#plugin-files-reload")).toHaveAttribute("aria-label", "読み直す");
    expect(await callsOf("plugin_files")).toEqual([{ folder: "alpha", dir: "" }]);
    // Another plugin has its own tree.
    await mock("plugin_files", [entry("agents", true)]);
    await row(2).click();
    await waitForCount("#plugin-tree .plugin-file", 1);
    expect(await names()).toEqual(["agents"]);
    expect(await textsOf("#plugin-files-path")).toEqual(["~/.local/share/tsunagiai/plugins/beta"]);
    expect(await callsOf("plugin_files")).toEqual([{ folder: "beta", dir: "" }]);
  });

  it("opens a folder with a press and reads it, closes it with no read, and reads the open folders again with the button", async () => {
    await openTree();
    await treeRow("skills").click();
    await waitForCount("#plugin-tree .plugin-file", 5);
    expect(await names()).toEqual([".claude-plugin", "skills", "review", ".mcp.json", "README.md"]);
    await expect(treeRow("skills")).toHaveAttribute("aria-expanded", "true");
    expect(await browser.execute(() => document.querySelector<HTMLElement>('#plugin-tree .plugin-file[data-path="skills/review"]')!.style.getPropertyValue("--depth"))).toBe("1");
    expect(await callsOf("plugin_files")).toEqual([{ folder: "alpha", dir: "" }, { folder: "alpha", dir: "skills" }]);
    await treeRow("skills/review").click();
    await waitForCount("#plugin-tree .plugin-file", 6);
    await treeRow("skills").click();
    await waitForCount("#plugin-tree .plugin-file", 4);
    await expect(treeRow("skills")).toHaveAttribute("aria-expanded", "false");
    expect((await callsOf("plugin_files")).length).toBe(3);
    // Open again, then the button reads the plugin's folder and each open one once more.
    await treeRow("skills").click();
    await waitForCount("#plugin-tree .plugin-file", 6);
    const again = await mock("plugin_files", [entry("skills", true), entry("NEW.md")]);
    await browser.execute(() => document.getElementById("plugin-files-reload")!.click());
    await waitForCalls(again, 3);
    expect((await callsOf(again)).map((c) => (c as { dir: string }).dir).sort()).toEqual(["", "skills", "skills/review"]);
  });

  it("opens a file on a double press as a tab with its text, and a single press only selects it", async () => {
    await openTree();
    const read = await mock("plugin_file_read", text("# Readme\n"));
    await treeRow("README.md").click();
    await expect(treeRow("README.md")).toHaveAttribute("data-selected", "true");
    await browser.pause(300);
    expect(await callsOf(read)).toEqual([]);
    await doublePress("README.md");
    expect(await waitForCalls(read)).toEqual([{ folder: "alpha", path: "README.md" }]);
    await waitForShown("# Readme\n");
    expect(await tabs()).toEqual(["Claude Code", "README.md"]);
    await expect($("#plugin-tabs .plugin-tab:nth-child(2) .plugin-tab-btn")).toHaveAttribute("aria-selected", "true");
    await expect($(term)).not.toBeDisplayed();
    await expect(treeRow("README.md")).toHaveAttribute("data-open", "true");
    expect(await textsOf("#plugin-editors .plugin-edit:not([hidden]) .plugin-edit-path")).toEqual(["README.md"]);
    // The tab of Claude Code shows its terminal again, with no new start, and the editor is kept.
    await $("#plugin-tabs .plugin-tab:nth-child(1) .plugin-tab-btn").click();
    await expect($(`${term}.claude-code-pane`)).toBeDisplayed();
    await expect($("#plugin-editors")).not.toBeDisplayed();
    // The same file again shows its tab: no second tab and no second read.
    await doublePress("README.md");
    await waitForShown("# Readme\n");
    expect(await tabs()).toEqual(["Claude Code", "README.md"]);
    expect(await count("#plugin-editors .plugin-edit")).toBe(1);
    expect((await callsOf("claude_code_start")).length).toBe(1);
  });

  it("shows the file that cannot be read as a card and gives its tab back", async () => {
    await openTree();
    await mock("plugin_file_read", rejects("バイナリのファイルは開けません"));
    await doublePress("README.md");
    await expect($(CARD)).toHaveText("バイナリのファイルは開けません");
    await waitForCount("#plugin-tabs .plugin-tab", 1);
    expect(await tabs()).toEqual(["Claude Code"]);
    await expect($(`${term}.claude-code-pane`)).toBeDisplayed();
    expect(await count("#plugin-editors .plugin-edit")).toBe(0);
  });

  it("saves with Command and S, with the signature that was read and never by itself, and marks the tab until then", async () => {
    await openReadme();
    const write = await mock("plugin_file_write", saved("sig-2"));
    await typeIn("x", ".plugin-edit-body");
    await waitForCount("#plugin-tabs .plugin-tab-dirty", 1);
    await expect($("#plugin-editors .plugin-edit:not([hidden]) .plugin-edit-state")).toHaveText("未保存");
    await browser.pause(1500);
    expect(await callsOf(write)).toEqual([]);
    await browser.keys([COMMAND, "s"]);
    expect(await waitForCalls(write)).toEqual([{ folder: "alpha", path: "README.md", content: "# Readme\nx", crlf: false, signature: "sig-1" }]);
    await waitForCount("#plugin-tabs .plugin-tab-dirty", 0);
    await expect($("#plugin-editors .plugin-edit:not([hidden]) .plugin-edit-state")).toHaveText("保存しました");
    // The signature the save answered is the next save's.
    await typeIn("y", ".plugin-edit-body");
    await browser.keys([COMMAND, "s"]);
    expect(((await waitForCalls(write, 2))[1] as { signature: string; content: string })).toMatchObject({ signature: "sig-2", content: "# Readme\nxy" });
  });

  it("says a refused save on a card, writes nothing more and keeps the typing, and closes the tab with it", async () => {
    await openReadme();
    const write = await mock("plugin_file_write", { state: "changed", signature: "sig-1" });
    await typeIn("x", ".plugin-edit-body");
    await browser.keys([COMMAND, "s"]);
    await waitForCalls(write);
    await waitForText(CARD, "ディスクのファイルが変わっています");
    await expect($("#plugin-editors .plugin-edit:not([hidden]) .plugin-edit-state")).toHaveText("ディスクのファイルが変わっています");
    expect(await shownText()).toBe("# Readme\nx");
    expect(await count("#plugin-tabs .plugin-tab-dirty")).toBe(1);
    // The tab goes with the typing: the refusal stands and nothing is tried again.
    await tabClose(2).click();
    await waitForCount("#plugin-tabs .plugin-tab", 1);
    expect((await callsOf(write)).length).toBe(1);
    expect(await count("#plugin-editors .plugin-edit")).toBe(0);
  });

  it("saves the typing when its tab is closed, and keeps the tab when that save fails", async () => {
    await openReadme();
    const write = await mock("plugin_file_write", rejects("README.md を保存できません"));
    await typeIn("x", ".plugin-edit-body");
    await tabClose(2).click();
    await waitForCalls(write);
    await waitForText(CARD, "README.md を保存できません");
    expect(await tabs()).toEqual(["Claude Code", "README.md"]);
    expect(await shownText()).toBe("# Readme\nx");
    // Saved by hand, the tab closes at once with nothing more to write.
    await mock("plugin_file_write", saved("sig-2"));
    await browser.keys([COMMAND, "s"]);
    await waitForCalls(write);
    await waitForCount("#plugin-tabs .plugin-tab-dirty", 0);
    await tabClose(2).click();
    await waitForCount("#plugin-tabs .plugin-tab", 1);
    expect(await callsOf(write)).toEqual([{ folder: "alpha", path: "README.md", content: "# Readme\nx", crlf: false, signature: "sig-1" }]);
  });

  it("saves the typing of a file when its tab is closed", async () => {
    await openReadme();
    const write = await mock("plugin_file_write", saved("sig-2"));
    await typeIn("x", ".plugin-edit-body");
    await tabClose(2).click();
    await waitForCount("#plugin-tabs .plugin-tab", 1);
    expect(await callsOf(write)).toEqual([{ folder: "alpha", path: "README.md", content: "# Readme\nx", crlf: false, signature: "sig-1" }]);
    expect(await count("#plugin-editors .plugin-edit")).toBe(0);
  });

  it("reads the tree and an open file again by the clock, and never puts a text over typing", async () => {
    await openReadme();
    await mock("plugin_file_read", text("# Changed\n", "sig-2"));
    await mock("plugin_files", [entry("NEW.md")]);
    await waitForShown("# Changed\n");
    await waitForCount("#plugin-tree .plugin-file", 1);
    expect(await names()).toEqual(["NEW.md"]);
    // Typing is not replaced, whatever the disk holds.
    await typeIn("x", ".plugin-edit-body");
    const read = await mock("plugin_file_read", text("# Third\n", "sig-3"));
    await browser.pause(4500);
    expect(await shownText()).toBe("# Changed\nx");
    expect(await callsOf(read)).toEqual([]);
  });

  it("reads an open file again with the signature it holds and draws the tree again only when a name changed", async () => {
    await openReadme();
    // The disk still holds the text: the answer carries no text, and the editor keeps what it has.
    const read = await mock("plugin_file_read", text("", "sig-1", ""));
    expect(((await waitForCalls(read))[0] as { known?: string }).known).toBe("sig-1");
    expect(await shownText()).toBe("# Readme\n");
    // The rows of the tree stay the same elements while the entries are the same.
    const mark = () =>
      browser.execute(() => {
        const found = document.querySelector('#plugin-tree .plugin-file[data-path="README.md"]');
        (window as unknown as { __row?: Element }).__row = found ?? undefined;
        return found !== null;
      });
    const same = () => browser.execute(() => (window as unknown as { __row?: Element }).__row === document.querySelector('#plugin-tree .plugin-file[data-path="README.md"]'));
    expect(await mark()).toBe(true);
    const files = await mock("plugin_files", TREE[""]);
    await waitForCalls(files);
    await browser.pause(300);
    expect(await same()).toBe(true);
    // A new name draws it again.
    await mock("plugin_files", [...TREE[""], entry("NEW.md")]);
    await waitForCount("#plugin-tree .plugin-file", 5);
    expect(await same()).toBe(false);
  });

  it("says on a card which unsaved typing went when its plugin left the folder", async () => {
    await openReadme();
    await typeIn("x", ".plugin-edit-body");
    await mock("plugins_list", [plugin("beta")]);
    await openTab("google");
    await openTab("plugins");
    await waitForCount("#plugin-list .plugin-row", 1);
    await expect($(CARD)).toHaveText("保存していない変更を破棄しました: alpha/README.md");
    expect(await count("#plugin-editors .plugin-edit")).toBe(0);
  });

  it("reads nothing while the tab of the settings is left, and again when it is shown", async () => {
    await openTree();
    const files = await mock("plugin_files", TREE[""]);
    await openTab("google");
    await browser.pause(4500);
    expect(await callsOf(files)).toEqual([]);
    await openTab("plugins");
    await waitForCalls(files);
  });

  // A-51 (#1644): D&D and clipboard paste on plugin Claude / Antigravity terminals.
  const dropPath = (folder: string, name = "shot.png") => `/Users/example/Library/Application Support/jp.mysis.tsunagiai/plugin-drops/${folder}/${name}`;
  const attachedImg = (folder: string, name = "shot.png") => ({ text: `${dropPath(folder, name).replace(/ /g, "\\ ")} `, bracketed: true });
  const attachedFile = (folder: string, name = "notes.txt") => ({ text: `'${dropPath(folder, name)}' `, bracketed: false });
  const NOTE = btoa("hello");
  const termInput = "#plugin-term .orca-term-box:not([hidden]) .xterm-helper-textarea";

  it("attaches pasted and dropped images/files on Claude and Antigravity tabs and sends formatted paths to claude_code_input", async () => {
    await openPlugins(undefined, { plugin_agents_available: { claude: true, agy: true } });
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    // Enable bracketed paste in the terminal so image paste wraps with ESC[200~ ... ESC[201~.
    await sendClaudeCode({ kind: "output", data: "\x1b[?2004h" });
    const attach = await mock("plugin_attach_file", attachedImg("alpha"));
    const input = await mock("claude_code_input", null);
    expect(await fire("paste", termInput, [image()])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ folder: "alpha", name: "shot.png", data: PNG }]);
    expect(await waitForCalls(input)).toEqual([{ id: "plugin:alpha/1", text: `\x1b[200~${attachedImg("alpha").text}\x1b[201~` }]);

    // Non-image file is sent as single-quoted text without bracketed paste.
    await mock("plugin_attach_file", attachedFile("alpha"));
    expect(await fire("dragover", term, [note])).toBe(true);
    expect(await fire("drop", term, [note])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ folder: "alpha", name: "notes.txt", data: NOTE }]);
    expect((await waitForCalls(input, 2))[1]).toEqual({ id: "plugin:alpha/1", text: attachedFile("alpha").text });

    // Works identically on an Antigravity tab.
    await pickAddAgent("Antigravity を起動");
    await waitForCalls("claude_code_start", 2);
    await mock("plugin_attach_file", attachedImg("alpha", "mock.png"));
    expect(await fire("drop", term, [image("mock.png")])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ folder: "alpha", name: "mock.png", data: PNG }]);
    expect((await waitForCalls(input, 3))[2]).toEqual({ id: "plugin:alpha/2", text: attachedImg("alpha", "mock.png").text });
  });

  it("does not send attached path when the user switched tabs while plugin_attach_file was in flight", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    const attach = await mock("plugin_attach_file", holds);
    const input = await mock("claude_code_input", null);
    await fire("paste", termInput, [image()]);
    await waitForCalls(attach);
    await row(2).click();
    await waitForCalls("claude_code_start", 2);
    await release(attach, attachedImg("alpha"));
    await browser.pause(400);
    expect(await callsOf(input)).toEqual([]);
  });

  it("shows a failure card for oversized or rejected attachments and ignores drops on non-plugin PTYs", async () => {
    await openPlugins();
    await waitForCount("#plugin-list .plugin-row", 2);
    await row(1).click();
    await waitForCalls("claude_code_start");
    const attach = await mock("plugin_attach_file", rejects("プラグイン「alpha」がありません"));
    const input = await mock("claude_code_input", null);
    await fire("drop", term, [huge]);
    await expect($(CARD)).toHaveText("ファイルは 20 MiB までです");
    expect(await callsOf(attach)).toEqual([]);
    await fire("paste", termInput, [image()]);
    await waitForCalls(attach);
    await waitForText(CARD, "プラグイン「alpha」がありません");
    expect(await callsOf(input)).toEqual([]);

    // Non-plugin/non-skill PTY (Todo prompt screen, builtinTools: false) does not accept drops or pastes.
    await openTab("claude");
    await $("#claude-prompt .text-btn").click();
    await waitForCalls("claude_code_start", 2);
    const promptInput = "#prompt-term .orca-term-box:not([hidden]) .xterm-helper-textarea";
    await fire("paste", promptInput, [image()]);
    await fire("drop", "#prompt-term", [note]);
    await browser.pause(300);
    expect((await callsOf(attach)).length).toBe(1);
    expect(await callsOf("orca_attach_file")).toEqual([]);
    expect(await callsOf(input)).toEqual([]);
  });

  // A-51 (#1661): round-trip between Settings > Plugins and the development screen shares the workspace, PTY, and unsaved editor.
  it("keeps the PTY running and unsaved editor text across round-trips between Settings > Plugins and the development screen", async () => {
    await openReadme("# Readme\n");
    await typeIn("x", ".plugin-edit-body");
    await waitForCount("#plugin-tabs .plugin-tab-dirty", 1);
    expect((await callsOf("claude_code_start")).length).toBe(1);

    // Move to the development screen and mount the workspace in #orca-plugin.
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    await $('#orca-feed .orca-plugin-project[data-plugin="alpha"]').click();
    await expect($("#orca-plugin")).toBeDisplayed();
    await expect($("#orca-plugin #plugin-workspace")).toExist();
    await expect($("#plugin-tabs .plugin-tab-dirty")).toExist();
    await waitForShown("# Readme\nx");

    // Switching to the Claude Code tab in #orca-plugin reuses the existing PTY without restarting it.
    await $("#plugin-tabs .plugin-tab:nth-child(1) .plugin-tab-btn").click();
    await expect($(term)).toBeDisplayed();
    expect((await callsOf("claude_code_start")).length).toBe(1);

    // Switch back to the file tab, type more, then return to Settings > Plugins.
    await $("#plugin-tabs .plugin-tab:nth-child(2) .plugin-tab-btn").click();
    await typeIn("y", ".plugin-edit-body");
    await $("#nav-settings").click();
    await openTab("plugins");
    await expect($("#settings-panel-plugins #plugin-workspace")).toExist();
    await expect($("#plugin-list-toggle")).not.toBeDisplayed();
    await expect($("#plugin-tabs .plugin-tab-dirty")).toExist();
    await waitForShown("# Readme\nxy");

    // Switching back to the Claude Code tab in Settings > Plugins still does not restart the PTY.
    await $("#plugin-tabs .plugin-tab:nth-child(1) .plugin-tab-btn").click();
    await expect($(term)).toBeDisplayed();
    expect((await callsOf("claude_code_start")).length).toBe(1);
  });

  // #1786: restores running plugin PTY tabs from the daemon, reattaches on first show, and restarts with claude_code_start after an abnormal end.
  it("restores running plugin tabs from claude_code_list, reattaches, and uses claude_code_start on restart", async () => {
    await openPlugins([plugin("alpha"), plugin("beta")], {
      claude_code_list: [{ id: "plugin:alpha/2", agent: "claude", launch: 5, startedAt: Date.now() - 15_000 }],
    });
    await waitForCount("#plugin-list .plugin-row", 2);
    expect(await callsOf("claude_code_start")).toEqual([]);
    expect(await callsOf("claude_code_attach")).toEqual([]);

    await row(1).click();
    const [attach] = await waitForCalls("claude_code_attach", 1);
    expect(attach).toMatchObject({ id: "plugin:alpha/2" });
    expect(await callsOf("claude_code_start")).toEqual([]);
    expect(await tabs()).toEqual(["Claude Code"]);

    await sendClaudeCodeAttach({ kind: "output", data: "plugin scrollback\r\n" }, 0);
    await sendClaudeCodeAttach({ kind: "output", data: "plugin live output" }, 0);
    await waitForText(`${term} .xterm-rows`, "plugin scrollback");
    await waitForText(`${term} .xterm-rows`, "plugin live output");

    // Non-clean exit keeps the tab open; leaving and returning restarts via claude_code_start, not claude_code_attach.
    await sendClaudeCodeAttach({ kind: "ended", message: "プロセスが終了しました", clean: false }, 0);
    await waitForText(`${term} .xterm-rows`, "プロセスが終了しました");
    await openTab("google");
    await openTab("plugins");
    const [restarted] = await waitForCalls("claude_code_start", 1);
    expect(restarted).toMatchObject({ id: "plugin:alpha/2", builtinTools: true, permissionMode: "auto", agent: "claude" });
    expect((await callsOf("claude_code_attach")).length).toBe(1);
  });

  // Closing an unshown restored tab must still call claude_code_close with its launch so the daemon process does not leak.
  it("closes an unshown restored plugin tab via claude_code_close with id and launch", async () => {
    await openPlugins([plugin("alpha")], {
      claude_code_list: [
        { id: "plugin:alpha/2", agent: "claude", launch: 5, startedAt: Date.now() - 20_000 },
        { id: "plugin:alpha/3", agent: "agy", launch: 9, startedAt: Date.now() - 10_000 },
      ],
    });
    const close = await mock("claude_code_close", null);
    await waitForCount("#plugin-list .plugin-row", 1);
    await row(1).click();
    await waitForCalls("claude_code_attach", 1);
    expect(await tabs()).toEqual(["Claude Code", "Antigravity"]);

    // Close the second tab without ever showing it.
    await $("#plugin-tabs .plugin-tab:nth-child(2) .plugin-tab-close").click();
    const [closed] = await waitForCalls(close, 1);
    expect(closed).toEqual({ id: "plugin:alpha/3", launch: 9 });
    expect((await callsOf("claude_code_attach")).length).toBe(1);
    expect(await tabs()).toEqual(["Claude Code"]);
  });
});

describe("settings: Antigravity (A-53)", () => {
  const openAntigravity = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_check: checked([]), claude_status: claudeReady, ...fixtures });
    await $("#nav-settings").click();
    await expect($("#settings")).toBeDisplayed();
    expect(await callsOf("antigravity_status")).toEqual([]);
    await openTab("antigravity");
  };

  it("shows the connection card with installed status, version and path, and refreshes on 確認する", async () => {
    await openAntigravity({
      antigravity_status: { installed: true, path: "/opt/homebrew/bin/agy", version: "agy 1.2.3" },
    });
    await waitForCalls("antigravity_status");
    expect(await textsOf("#settings-panel-antigravity > .card .card-head h2")).toEqual(["Antigravity の接続", "AI 使用量"]);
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

  it("mounts the shared AI usage per-PC switches and keeps them in sync with the Claude tab", async () => {
    await openAntigravity({
      antigravity_status: { installed: true, path: "/opt/homebrew/bin/agy", version: "agy 1.2.3" },
      ai_usage_launchd_list: [
        { environment: null, name: "my-mac", enabled: false, error: null },
        { environment: "PC 1", name: "PC 1", enabled: true, error: null },
      ],
    });
    await waitForCalls("ai_usage_launchd_list");
    expect(await textsOf("#antigravity-ai-usage .item-name")).toEqual(["my-mac", "PC 1"]);
    const agyLocal = $('#antigravity-ai-usage button.switch[data-ai-usage-env="local"]');
    const agyRemote = $('#antigravity-ai-usage button.switch[data-ai-usage-env="remote:PC 1"]');
    await expect(agyLocal).toHaveAttribute("aria-checked", "false");
    await expect(agyRemote).toHaveAttribute("aria-checked", "true");

    const set = await mock("ai_usage_launchd_set", true);
    await agyLocal.click();
    expect(await waitForCalls(set)).toEqual([{ environment: null, enabled: true }]);
    await expect(agyLocal).toHaveAttribute("aria-checked", "true");

    // Switching to Claude tab reflects the toggled state immediately (even before reload returns).
    const holdList = await mock("ai_usage_launchd_list", holds);
    await openTab("claude");
    const claudeLocal = $('#claude-ai-usage button.switch[data-ai-usage-env="local"]');
    await expect(claudeLocal).toHaveAttribute("aria-checked", "true");
    await release(holdList, [
      { environment: null, name: "my-mac", enabled: true, error: null },
      { environment: "PC 1", name: "PC 1", enabled: true, error: null },
    ]);
  });
});
