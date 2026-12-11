import type { AiUsageAll } from "../../ts/bindings/AiUsageAll";
import type { MergedClaudeAccount } from "../../ts/bindings/MergedClaudeAccount";
import type { MergedCodexAccount } from "../../ts/bindings/MergedCodexAccount";
import { askScreen, boot, callsOf, claudeKeyReady, claudeLoggedOut, claudeMissing, claudeReady, count, databaseProfile, dueToday, emitEvent, holds, inbox, mock, mocks, onceId, orcaOverview, orcaRow, rejects, release, rowOf, setClock, slackLoad, slackTs, socketStatus, task, textsOf, threadDetail, threadLoaded, timeline, timelineMessage, timers, today, todoData, waitForCalls, waitForCount, waitForText, weekOfToday, CARD } from "../support";

const footerRight = () =>
  browser.execute(() => [...document.querySelectorAll<HTMLElement>("#footer-right > *")].filter((e) => e.offsetParent !== null).map((e) => e.id));

// Every reset is in the future, as Rust leaves out an expired entry.
const later = (days: number) => Math.floor(Date.now() / 1000) + days * 24 * 3600;
const formatLocal = (unixSecs: number) => {
  const d = new Date(unixSecs * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const formatLocalTime = (unixSecs: number) => {
  const d = new Date(unixSecs * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
};
const account = (over: Partial<MergedClaudeAccount> = {}): MergedClaudeAccount => ({ accountUuid: "u1", email: "claude@example.com", plan: "Max", profiles: ["work"], usedPercent: 42, resetsAt: later(3), machines: ["my-mac"], ...over });
const usageAll = (claudeAccounts: MergedClaudeAccount[], antigravity: AiUsageAll["antigravity"] = null, codexAccounts: MergedCodexAccount[] = []): AiUsageAll => ({ claudeAccounts, codexAccounts, antigravity });

describe("sidebar", () => {
  it("keeps the AI usage heading and settings button visible with no usage, shows no Claude avatar, and the footer right is the version then settings", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady, machine_resources: [] });
    await $("#nav-orca").click();
    await waitForCalls("ai_usage_all");
    await expect($("#sidebar")).not.toExist();
    await expect($("#left-nav #ai-usage")).not.toExist();
    await expect($("#orca-dock")).toBeDisplayed();
    await expect($("#ai-usage")).toBeDisplayed();
    await expect($("#ai-usage-settings-btn")).toBeDisplayed();
    await expect($(".ai-tile")).not.toExist();
    await expect($("#claude-btn")).not.toExist();
    expect(await footerRight()).toEqual(["app-version", "nav-settings"]);
    await expect($("#add-account")).not.toExist();
  });

  it("shows the running version from app_info beside settings in the footer right", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await expect($("#app-version")).toHaveText("v1.2.3");
    expect(await callsOf("app_info")).toHaveLength(1);
    const [version, settings] = await Promise.all([rectOf("#app-version"), rectOf("#nav-settings")]);
    expect(version.right).toBeLessThanOrEqual(settings.left);
    expect(Math.abs((version.top + version.bottom) / 2 - (settings.top + settings.bottom) / 2)).toBeLessThanOrEqual(2);
  });

  it("starts the icons below the traffic lights, and is a place to drag the window by", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await expect($("#orca-header")).toHaveAttribute("data-tauri-drag-region");
    // The traffic lights sit at the top of the column (trafficLightPosition y 20, 14px high); the first icon starts under them.
    const top = await browser.execute(() => document.getElementById("nav-orca")!.getBoundingClientRect().top);
    expect(top).toBeGreaterThanOrEqual(40);
    await expect($("#nav-orca")).not.toHaveAttribute("data-tauri-drag-region");
  });

  for (const [name, status] of [
    ["Claude Code is missing", claudeMissing],
    ["Claude is logged out", claudeLoggedOut],
  ] as const) {
    it(`puts the login dot on no tile when ${name}`, async () => {
      await boot({ inbox: inbox(), claude_status: status, ai_usage_all: usageAll([account()]) });
      // The mock answers at once, so by the next script the Orca dock has heard it.
      await waitForCalls("claude_status");
      await $("#nav-orca").click();
      await expect($(".ai-tile")).toBeDisplayed();
      await expect($(".ai-tile .ai-login")).not.toExist();
    });
  }

  const popup = () => $("#update-pop");
  const menu = () => $("#version-menu");
  const rectOf = (selector: string) =>
    browser.execute((s) => {
      const r = document.querySelector(s)!.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width };
    }, selector);
  const update = (mode: "manual" | "auto", over: Record<string, unknown> = {}) => ({ inbox: inbox(), claude_status: claudeReady, update_mode: mode, check_update: { version: "9.9.9", installed: false }, ...over });
  const modeButton = (label: string) => $("#update-mode").$(`button=${label}`);
  // A press outside the popover as the browser sends it, because the E2E app has no pointer.
  const pressOutside = () => browser.execute(() => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  const pressEscape = () => browser.execute(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  const openByVersion = async () => {
    await expect($("#app-version")).toHaveText("v1.2.3");
    await $("#app-version").click();
    await menu().waitForDisplayed();
  };
  // The button is in the version menu, so while the notice shows it is pressed by the script.
  const recheck = () => browser.execute(() => document.getElementById("update-recheck")!.click());

  it("manual: shows the popover at the bottom right with the new version, and on a press replaces the app and restarts it", async () => {
    await boot(update("manual"));
    await popup().waitForDisplayed();
    await expect($("#update-pop-title")).toHaveText("v9.9.9 があります");
    await expect($("#update-pop-text")).toHaveText("入れ替えて再起動します");
    await expect($("#update-later")).toHaveText("あとで");
    await expect($("#update-go")).toHaveText("更新して再起動");
    for (const id of ["update-status", "update-recheck", "update-mode"]) await expect($(`#update-pop #${id}`)).not.toExist();
    await expect(menu()).not.toBeDisplayed();
    const rect = await rectOf("#update-pop");
    expect({ width: rect.width, right: await browser.execute(() => innerWidth), bottom: await browser.execute(() => innerHeight) }).toEqual({ width: 320, right: rect.right + 24, bottom: rect.bottom + 48 });
    expect(await browser.execute(() => document.getElementById("update-pop")!.contains(document.activeElement))).toBe(false);
    expect(await footerRight()).toEqual(["app-version", "nav-settings"]);
    expect(await callsOf("install_update")).toEqual([]);
    const install = await mock("install_update", null);
    const restart = await mock("restart_app", null);
    await $("#update-go").click();
    expect(await waitForCalls(restart)).toEqual([null]);
    expect(await callsOf(install)).toEqual([null]);
  });

  it("shows the new version with an arrow and the red dot on the version button, and no dot on the settings button, while an update is out", async () => {
    await boot(update("manual"));
    await popup().waitForDisplayed();
    await expect($("#app-version")).toHaveText("v1.2.3 → v9.9.9");
    await expect($("#app-version")).toHaveAttribute("aria-label", "v1.2.3（v9.9.9 があります）");
    await expect($("#app-version")).toHaveAttribute("aria-expanded", "false");
    await expect($("#app-version .ver-dot")).toBeDisplayed();
    await expect($("#nav-settings .nav-dot")).not.toExist();
    await expect($("#nav-settings")).toHaveAttribute("aria-label", "設定");
  });

  it("auto: replaces the app by itself, then the popover asks for a restart and the button restarts the app and nothing else", async () => {
    await boot(update("auto"));
    expect(await waitForCalls("install_update")).toEqual([null]);
    await popup().waitForDisplayed();
    await expect($("#update-pop-title")).toHaveText("v9.9.9 の準備ができました");
    await expect($("#update-pop-text")).toHaveText("再起動すると反映されます");
    await expect($("#update-go")).toHaveText("再起動");
    await expect($("#update-pop #update-status")).not.toExist();
    expect(await callsOf("restart_app")).toEqual([]);
    const [check, install, restart] = await mocks({ check_update: { version: "9.9.9", installed: true }, install_update: null, restart_app: null });
    await $("#update-go").click();
    expect(await waitForCalls(restart)).toEqual([null]);
    await waitForCalls(check);
    expect(await callsOf(install)).toEqual([]);
    await expect(popup()).toBeDisplayed();
    await expect($("#update-go")).toHaveText("再起動");
  });

  it("auto: while the restart waits, a version newer than the replaced one is replaced too, and the same version is not", async () => {
    await boot(update("auto"));
    expect(await waitForCalls("install_update")).toEqual([null]);
    await expect($("#update-pop-text")).toHaveText("再起動すると反映されます");
    const same = await mock("check_update", { version: "9.9.9", installed: true });
    const install = await mock("install_update", null);
    await recheck();
    await waitForCalls(same);
    await browser.pause(300);
    expect(await callsOf(install)).toEqual([]);
    const newer = await mock("check_update", { version: "9.9.10", installed: false });
    await recheck();
    await waitForCalls(newer);
    expect(await waitForCalls(install)).toEqual([null]);
    await expect($("#update-pop-title")).toHaveText("v9.9.10 の準備ができました");
    await expect($("#update-pop-text")).toHaveText("再起動すると反映されます");
    await expect($("#update-go")).toHaveText("再起動");
  });

  it("waits while the update is on its way, and on a failure shows the error and keeps the popover", async () => {
    await boot(update("manual"));
    await popup().waitForDisplayed();
    const install = await mock("install_update", holds);
    const restart = await mock("restart_app", null);
    await $("#update-go").click();
    await waitForCalls(install);
    await expect($("#update-go")).toBeDisabled();
    await release(install, rejects("disk full"));
    await expect($(CARD)).toHaveText(expect.stringContaining("disk full"));
    await expect(popup()).toBeDisplayed();
    await expect($("#update-go")).toBeEnabled();
    expect(await callsOf(restart)).toEqual([]);
  });

  it("closes with あとで for that version only: the same version stays away, a newer one shows it, and the dot stays", async () => {
    await boot(update("manual"));
    await popup().waitForDisplayed();
    await $("#update-later").click();
    await expect(popup()).not.toBeDisplayed();
    await expect($("#app-version")).toHaveAttribute("aria-expanded", "false");
    await expect($("#app-version .ver-dot")).toBeDisplayed();
    await expect($("#app-version")).toHaveText("v1.2.3 → v9.9.9");
    const same = await mock("check_update", { version: "9.9.9", installed: false });
    await recheck();
    await waitForCalls(same);
    await browser.pause(300);
    await expect(popup()).not.toBeDisplayed();
    const newer = await mock("check_update", { version: "9.9.10", installed: false });
    await recheck();
    await waitForCalls(newer);
    await popup().waitForDisplayed();
    await expect($("#update-pop-title")).toHaveText("v9.9.10 があります");
  });

  it("stacks a toast above the popover while it shows, and puts it back at the corner when the popover closes", async () => {
    await boot(update("manual"));
    await waitForCount("#unread-threads li", 2);
    await popup().waitForDisplayed();
    await mock("archive", true);
    const row = rowOf("unread-threads", "First unread");
    await row.moveTo();
    await row.$(".archive-row").click();
    await expect($(".toast")).toBeDisplayed();
    const toast = await rectOf(".toast");
    const pop = await rectOf("#update-pop");
    expect(toast.bottom).toBeLessThanOrEqual(pop.top);
    expect(toast.right).toBe(pop.right);
    await $("#update-later").click();
    expect(await browser.execute(() => getComputedStyle(document.querySelector(".toast")!).bottom)).toBe("48px");
  });

  it("opens with a press of the version when no update is out, and closes with a second press, a press outside and Esc", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await expect($("#app-version")).toHaveText("v1.2.3");
    await expect($("#app-version")).not.toHaveAttribute("aria-label");
    await expect($("#app-version .ver-dot")).not.toBeDisplayed();
    await expect(menu()).not.toBeDisplayed();
    await $("#app-version").click();
    await menu().waitForDisplayed();
    await expect(popup()).not.toBeDisplayed();
    await expect($("#app-version")).toHaveAttribute("aria-expanded", "true");
    await expect($("#version-menu-title")).toHaveText("v1.2.3");
    await expect($("#update-status")).toHaveText("最新");
    await expect($("#update-recheck")).toBeEnabled();
    await expect($("#update-mode")).toBeDisplayed();
    await expect($("#version-menu-actions")).not.toBeDisplayed();
    await $("#app-version").click();
    await expect(menu()).not.toBeDisplayed();
    await $("#app-version").click();
    await menu().waitForDisplayed();
    await pressOutside();
    await expect(menu()).not.toBeDisplayed();
    await $("#app-version").click();
    await menu().waitForDisplayed();
    await pressEscape();
    await expect(menu()).not.toBeDisplayed();
    await expect($("#app-version")).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the notice on a press outside and on Esc, and a press of the version counts it as あとで and shows the menu instead, never both", async () => {
    await boot(update("manual"));
    await popup().waitForDisplayed();
    await pressOutside();
    await pressEscape();
    await expect(popup()).toBeDisplayed();
    await $("#app-version").click();
    await menu().waitForDisplayed();
    await expect(popup()).not.toBeDisplayed();
    await expect($("#app-version")).toHaveAttribute("aria-expanded", "true");
    await expect($("#version-menu-title")).toHaveText("v1.2.3");
    await expect($("#update-status")).toHaveText("更新あり");
    await expect($("#update-mode")).toBeDisplayed();
    await expect($("#version-go")).toHaveText("v9.9.9 に更新して再起動");
    await expect($("#app-version .ver-dot")).toBeDisplayed();
    await $("#app-version").click();
    await expect(menu()).not.toBeDisplayed();
    await expect(popup()).not.toBeDisplayed();
  });

  it("shows 再起動待ち and the restart button in the menu once the app is replaced, and stacks the toast above the menu", async () => {
    await boot(update("auto"));
    expect(await waitForCalls("install_update")).toEqual([null]);
    await popup().waitForDisplayed();
    await $("#app-version").click();
    await menu().waitForDisplayed();
    await expect($("#update-status")).toHaveText("再起動待ち");
    await expect($("#version-go")).toHaveText("v9.9.9 に再起動");
    await waitForCount("#unread-threads li", 2);
    await mock("archive", true);
    const row = rowOf("unread-threads", "First unread");
    await row.moveTo();
    await row.$(".archive-row").click();
    await expect($(".toast")).toBeDisplayed();
    expect((await rectOf(".toast")).bottom).toBeLessThanOrEqual((await rectOf("#version-menu")).top);
    const restart = await mock("restart_app", null);
    await $("#version-go").click();
    expect(await waitForCalls(restart)).toEqual([null]);
  });

  it("opens again with a press of the version after あとで, with the buttons of the update, and a press outside closes it", async () => {
    await boot(update("manual"));
    await popup().waitForDisplayed();
    await $("#update-later").click();
    await expect(popup()).not.toBeDisplayed();
    await $("#app-version").click();
    await menu().waitForDisplayed();
    await expect(popup()).not.toBeDisplayed();
    await expect($("#version-go")).toBeDisplayed();
    await pressOutside();
    await expect(menu()).not.toBeDisplayed();
    await expect(popup()).not.toBeDisplayed();
  });

  it("shows the version and 対応していません without checking where the app cannot update itself", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady, app_info: { version: "0.15.0", updatable: false } });
    await expect($("#app-version")).toHaveText("v0.15.0");
    await $("#app-version").click();
    await menu().waitForDisplayed();
    await expect($("#version-menu-title")).toHaveText("v0.15.0");
    await expect($("#update-status")).toHaveText("対応していません");
    await expect($("#update-recheck")).toBeDisabled();
    await expect($("#update-mode")).not.toBeDisplayed();
    expect(await callsOf("check_update")).toEqual([]);
  });

  it("saves the mode with set_update_mode, and marks the chosen one", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady, update_mode: "manual" });
    await openByVersion();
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
    await boot(update("manual"));
    await popup().waitForDisplayed();
    await $("#app-version").click();
    await menu().waitForDisplayed();
    await expect($("#update-status")).toHaveText("更新あり");
    const install = await mock("install_update", null);
    await modeButton("自動").click();
    expect(await waitForCalls(install)).toEqual([null]);
    await expect($("#update-status")).toHaveText("再起動待ち");
  });

  it("checks again on 今すぐ確認, and draws the new version in the menu and on the button, with no notice over the menu", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await openByVersion();
    await expect($("#update-status")).toHaveText("最新");
    const check = await mock("check_update", { version: "9.9.9", installed: false });
    await $("#update-recheck").click();
    expect(await waitForCalls(check)).toEqual([null]);
    await expect($("#update-status")).toHaveText("更新あり");
    await expect($("#version-go")).toHaveText("v9.9.9 に更新して再起動");
    await expect(popup()).not.toBeDisplayed();
    await expect($("#app-version")).toHaveText("v1.2.3 → v9.9.9");
  });

  it("replaces the app and restarts it from the menu after あとで, and the button waits while it works", async () => {
    await boot(update("manual"));
    await popup().waitForDisplayed();
    await $("#update-later").click();
    await $("#app-version").click();
    await menu().waitForDisplayed();
    const install = await mock("install_update", holds);
    const restart = await mock("restart_app", null);
    await $("#version-go").click();
    await waitForCalls(install);
    await expect($("#version-go")).toBeDisabled();
    await release(install, null);
    expect(await waitForCalls(restart)).toEqual([null]);
    expect(await callsOf(install)).toEqual([null]);
  });

  it("keeps the version and settings at the bottom right of the footer with no account, no Claude and no update", async () => {
    await boot({ inbox: { ...inbox(), accounts: [], threads: [], historyIds: {} }, claude_status: claudeMissing });
    await waitForCalls("claude_status");
    expect(await footerRight()).toEqual(["app-version", "nav-settings"]);
    expect(await browser.execute(() => Math.round(innerHeight - document.getElementById("orca-footer")!.getBoundingClientRect().bottom))).toBe(0);
  });

  const waitForBadge = (args: { count: number; upcoming: number[] }) =>
    browser.waitUntil(async () => JSON.stringify((await callsOf("set_badge")).at(-1)) === JSON.stringify(args), {
      timeoutMsg: `set_badge was not called with ${JSON.stringify(args)}`,
    });

  it("sets the Dock badge to the unread threads plus the tasks that are due, and sends the moments of those still ahead", async () => {
    const todo = todoData();
    const someday = task("k6", "Someday", "p0", "upcoming");
    todo.tasks.push(task("k5", "Late bill", "p0", "overdue"), someday);
    await boot({ inbox: inbox(), todoist_load: todo, claude_status: claudeReady });
    await waitForBadge({ count: 4, upcoming: [someday.dueAt!] });
  });

  it("counts a task from its due moment: a time ahead and tomorrow are not counted, a time that has come and a day with no time are, and no due date never is", async () => {
    const todo = todoData();
    const [morning, noon, tomorrow] = [dueToday(task("k5", "Morning", "p0", "today"), "08:00"), dueToday(task("k6", "Noon", "p0", "today"), "12:00"), task("k9", "Tomorrow", "p0", "upcoming")];
    todo.tasks.push(morning, noon, dueToday(task("k7", "All day", "p0", "today"), null), task("k8", "Yesterday", "p0", "overdue"), tomorrow);
    await boot({ inbox: inbox(), todoist_load: todo, claude_status: claudeReady });
    // A load that never answers: only the clock can move the count from here.
    const load = await mock("todoist_load", holds);
    await setClock(`${today}T07:59:00`);
    await waitForBadge({ count: 5, upcoming: [morning.dueAt!, noon.dueAt!, tomorrow.dueAt!] });
    await expect($("#nav-todo .nav-count")).toHaveText("3");
    await expect($("#nav-todo")).toHaveAttribute("aria-label", "Todo（期限到来 3 件）");
    await setClock(`${today}T08:00:30`);
    await waitForBadge({ count: 6, upcoming: [noon.dueAt!, tomorrow.dueAt!] });
    await expect($("#nav-todo .nav-count")).toHaveText("4");
    await setClock(`${today}T12:00:00`);
    await waitForBadge({ count: 7, upcoming: [tomorrow.dueAt!] });
    await expect($("#nav-todo .nav-count")).toHaveText("5");
    expect((await callsOf(load)).length).toBeLessThanOrEqual(1);
  });

  const unreadSlack = (n: number) => Array.from({ length: n }, (_, i) => timelineMessage(slackTs(i + 1, i), `Person ${i}`, "dev", `unread ${i}`, { unread: true, channel: `C${i}` }));
  const waitingOrca = () => orcaOverview([orcaRow("example-api", "main", "Task of example-api", { group: "waiting" })]);

  it("sets the Dock badge when only Slack has unread messages, and takes it off when they are read", async () => {
    await boot({ inbox: inbox([]), slack_load: slackLoad, slack_timeline: timeline(unreadSlack(2), { refreshSecs: 1 }), claude_status: claudeReady });
    await waitForBadge({ count: 2, upcoming: [] });
    await mock("slack_timeline", timeline([], { refreshSecs: 1 }));
    await waitForBadge({ count: 0, upcoming: [] });
  });

  it("sets the Dock badge when only Orca has a session that waits for the user", async () => {
    await boot({ inbox: inbox([]), orca_overview: waitingOrca(), claude_status: claudeReady });
    await expect($("#nav-orca .nav-count")).toHaveText("1");
    await waitForBadge({ count: 1, upcoming: [] });
  });

  it("sets the Dock badge to the sum of the unread threads, the tasks that are due, the unread Slack messages and the Orca sessions that wait", async () => {
    await boot({ inbox: inbox(), todoist_load: todoData(), slack_load: slackLoad, slack_timeline: timeline(unreadSlack(3)), orca_overview: waitingOrca(), claude_status: claudeReady });
    await waitForBadge({ count: 7, upcoming: [] });
  });

  it("orders the sidebar as Orca, mail, calendar, Todo, Slack, the database and Jira", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, claude_status: claudeReady });
    await waitForCalls("claude_status");
    const ids = await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#left-nav .nav-item")].filter((e) => e.offsetParent !== null).map((e) => e.id));
    expect(ids).toEqual(["nav-orca", "nav-mail", "nav-calendar", "nav-todo", "nav-slack", "nav-database", "nav-jira"]);
    await expect($("#nav-slack")).toHaveAttribute("aria-label", "Slack");
  });

  it("shows unread-only mail count on #nav-mail and no left-pane add buttons (#2240)", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await expect($("#nav-mail .nav-count")).toHaveText("2");
    await expect($("#nav-mail .nav-count-read")).not.toExist();
    await expect($("#orca-list-plus")).not.toExist();
    await expect($("#left-mail-compose")).not.toExist();
    await expect($("#nav-mail")).toHaveAttribute("aria-label", "受信トレイ（未読 2 件）");
    await waitForBadge({ count: 2, upcoming: [] });

    // Read-only inbox: unread badge hidden, Dock badge 0.
    const readOnly = inbox().threads.filter((t) => !t.unread);
    await boot({ inbox: inbox(readOnly), claude_status: claudeReady });
    await expect($("#nav-mail .nav-count")).not.toBeDisplayed();
    await expect($("#nav-mail")).toHaveAttribute("aria-label", "受信トレイ");
  });

  it("supports quick actions on #left-mail-cards and #left-slack-cards without nested buttons (#2236)", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_timeline: timeline(unreadSlack(2)), claude_status: claudeReady });
    await waitForCount("#left-mail-cards .left-item-card", 2);
    await waitForCount("#left-slack-cards .left-item-card", 2);
    const slackSubs = await browser.execute(() => [...document.querySelectorAll("#left-slack-cards .left-item-sub")].map((e) => e.textContent ?? ""));
    expect([...slackSubs].sort()).toEqual(["Person 0: unread 0", "Person 1: unread 1"]);
    expect(slackSubs.some((s) => s.includes("U1"))).toBe(false);
    expect(await browser.execute(() => document.querySelectorAll("#left-nav button button").length)).toBe(0);

    const setRead = await mock("set_read", true);
    await browser.execute(() => document.querySelector<HTMLButtonElement>("#left-mail-cards .left-mail-read")!.click());
    expect(await waitForCalls(setRead)).toEqual([{ account: "me@example.com", id: "t1", read: true }]);
    await waitForCount("#left-mail-cards .left-item-card", 1);
    await expect($("#nav-mail .nav-count")).toHaveText("1");

    const archive = await mock("archive", true);
    await browser.execute(() => document.querySelector<HTMLButtonElement>("#left-mail-cards .left-mail-archive")!.click());
    expect(await waitForCalls(archive)).toEqual([{ account: "me@example.com", id: "t2" }]);
    await waitForCount("#left-mail-cards .left-item-card", 0);

    const markSlack = await mock("slack_mark_read", null);
    await browser.execute(() => document.querySelector<HTMLButtonElement>("#left-slack-cards .left-slack-read")!.click());
    expect((await waitForCalls(markSlack)).length).toBe(1);
    await waitForCount("#left-slack-cards .left-item-card", 1);

    const watchSlack = await mock("slack_watch", null);
    await mock("slack_timeline", timeline([]));
    await browser.execute(() => document.querySelector<HTMLButtonElement>("#left-slack-cards .left-slack-watch")!.click());
    expect((await waitForCalls(watchSlack)).length).toBe(1);
    await waitForCount("#left-slack-cards .left-item-card", 0);
  });

  it("draws a mail row and a Slack row as the flat row of development, with a line under it and no frame, ground, shadow or corner (A-5, #2269)", async () => {
    const working = orcaOverview([orcaRow("example-api", "main", "Task of example-api", { minutes: 3, latest: "Reading the page" })]);
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_timeline: timeline(unreadSlack(2)), orca_overview: working, claude_status: claudeReady });
    await $("#nav-orca").click();
    await waitForCount("#orca-feed .orca-active", 1);
    await waitForCount("#left-mail-cards .left-item-card", 2);
    await waitForCount("#left-slack-cards .left-item-card", 2);
    const look = await browser.execute(() => {
      const shape = (row: string, title: string, time: string, sub: string) => {
        const text = (selector: string) => {
          const el = document.querySelector(selector);
          return el === null ? null : getComputedStyle(el);
        };
        const open = text(row)!;
        return { padding: open.padding, size: open.fontSize, title: [text(title)?.fontSize, text(title)?.fontWeight], time: text(time)?.fontSize, sub: [text(sub)?.fontSize, text(sub)?.color] };
      };
      const frame = (list: string) => {
        const style = getComputedStyle(document.querySelector(`#${list} .left-item-card`)!);
        const sides = getComputedStyle(document.getElementById(list)!);
        return { border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth], line: style.borderBottomColor, ground: style.backgroundColor, shadow: style.boxShadow, radius: style.borderRadius, list: [sides.paddingLeft, sides.paddingRight, sides.rowGap] };
      };
      return {
        development: shape("#orca-feed .orca-active", "#orca-feed .orca-active-title", "#orca-feed .orca-active-time", "#orca-feed .orca-active-latest"),
        mail: shape("#left-mail-cards .left-item-open", "#left-mail-cards .left-item-title", "#left-mail-cards .left-item-date", "#left-mail-cards .left-item-sub"),
        slack: shape("#left-slack-cards .left-item-open", "#left-slack-cards .left-item-title", "#left-slack-cards .left-item-date", "#left-slack-cards .left-item-sub"),
        mailFrame: frame("left-mail-cards"),
        slackFrame: frame("left-slack-cards"),
      };
    });
    expect(look.development.padding).toBe("7px 10px");
    expect(look.mail).toEqual(look.development);
    expect(look.slack).toEqual(look.development);
    const flat = { border: ["0px", "0px", "1px", "0px"], line: "rgb(230, 238, 233)", ground: "rgba(0, 0, 0, 0)", shadow: "none", radius: "0px", list: ["0px", "0px", "0px"] };
    expect(look.mailFrame).toEqual(flat);
    expect(look.slackFrame).toEqual(flat);
  });

  // :hover and :focus never match in the E2E window: the rule that gives the band of buttons the row's ground is read from the stylesheet (e2e.md).
  it("gives the band of buttons of a row the ground of the hovered row, so the end of a long title does not show under it (A-5, #2273)", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_timeline: timeline(unreadSlack(2)), claude_status: claudeReady });
    await waitForCount("#left-mail-cards .left-item-card", 2);
    const ground = await browser.execute(() => {
      for (const sheet of document.styleSheets)
        for (const rule of sheet.cssRules)
          if (rule instanceof CSSStyleRule && rule.selectorText.includes(".left-item-actions") && rule.style.getPropertyValue("background") !== "") return { selector: rule.selectorText, background: rule.style.getPropertyValue("background") };
      return null;
    });
    expect(ground).not.toBeNull();
    expect(ground!.selector).toContain(".left-item-card:hover .left-item-actions");
    expect(ground!.selector).toContain(".left-item-card:focus-within .left-item-actions");
    expect(ground!.background).toContain("var(--row-hover)");
    expect(ground!.background).toContain("var(--bar)");
  });

  it("draws a 2px line under each feature, a 1px line under a head only when rows follow it, and compact 32px feature heads (A-5, A-23)", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await waitForCount(".feat-toggle", 7);
    await waitForCount("#left-mail-cards .left-item-card", 2);
    const line = await browser.execute(() => {
      const border = (selector: string) => {
        const style = getComputedStyle(document.querySelector(selector)!);
        return [style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor];
      };
      const height = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().height;
      return {
        withRows: border('.feat-toggle[data-screen="mail"]'),
        withRowsHead: border('.feat-toggle[data-screen="mail"] > .feat-head'),
        none: border('.feat-toggle[data-screen="calendar"]'),
        noneHead: border('.feat-toggle[data-screen="calendar"] > .feat-head'),
        calendarHead: height('.feat-toggle[data-screen="calendar"] > .feat-head'),
        databaseHead: height('.feat-toggle[data-screen="database"] > .feat-head'),
        featHeadH: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--feat-head-h")),
      };
    });
    expect(line.withRows).toEqual(["2px", "solid", "rgb(207, 220, 213)"]);
    expect(line.withRowsHead).toEqual(["1px", "solid", "rgb(207, 220, 213)"]);
    expect(line.none).toEqual(["2px", "solid", "rgb(207, 220, 213)"]);
    expect(line.noneHead[0]).toBe("0px");
    expect(line.featHeadH).toBe(32);
    expect(line.calendarHead).toBe(line.featHeadH);
    expect(line.databaseHead).toBe(line.featHeadH);
  });

  it("starts on development with no mail tab, folds only development, and shows the rows of the other five only when they have some (A-5)", async () => {
    const readOnly = inbox().threads.filter((t) => !t.unread);
    await boot({ inbox: inbox(readOnly), todoist_load: todoData(), claude_status: claudeReady });
    await expect($("#nav-orca")).toHaveAttribute("aria-current", "page");
    await expect($('#orca-ptabs .orca-ptab[data-feature="mail"]')).not.toExist();
    expect(await count("#left-nav .feat-fold")).toBe(1);
    await expect($('.feat-toggle[data-screen="orca"] .feat-fold')).toHaveAttribute("aria-expanded", "true");
    for (const screen of ["mail", "calendar", "todo", "slack", "database", "jira"]) {
      await expect($(`.feat-toggle[data-screen="${screen}"]`)).not.toHaveElementClass("folded");
      await expect($(`.feat-toggle[data-screen="${screen}"] .feat-fold`)).not.toExist();
    }
    for (const screen of ["mail", "calendar", "database", "jira"]) await expect($(`.feat-toggle[data-screen="${screen}"] .feat-body`)).toHaveText("");
    expect(await count("#left-mail-cards .left-item-card")).toBe(0);

    await boot({ inbox: inbox(), todoist_load: todoData(), claude_status: claudeReady });
    await expect($("#nav-orca")).toHaveAttribute("aria-current", "page");
    await waitForCount("#left-mail-cards .left-item-card", 2);
    await expect($("#left-mail-cards")).toBeDisplayed();
    expect(await count("#left-nav .feat-fold")).toBe(1);

    await $('.feat-toggle[data-screen="orca"] .feat-fold').click();
    await expect($('.feat-toggle[data-screen="orca"]')).toHaveElementClass("folded");
    await expect($('.feat-toggle[data-screen="orca"] .feat-fold')).toHaveAttribute("aria-expanded", "false");
    await expect($("#left-mail-cards")).toBeDisplayed();

    await $("#nav-mail").click();
    await expect($('#orca-ptabs .orca-ptab[data-feature="mail"]')).toExist();
  });

  it("opens a right-click menu on mail..jira in #left-nav to pop out and restore, skipping orca and disabled items (A-5, #2621)", async () => {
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
    const MENU = '.menu[role="menu"]';

    await boot({ inbox: { ...inbox(), accounts: [] }, todoist_load: todoData(), claude_status: claudeReady });
    // orca has no context menu
    await rightClick("#nav-orca");
    await expect($(MENU)).not.toExist();
    // disabled calendar has no context menu when no Google account is linked
    await expect($("#nav-calendar")).toBeDisabled();
    await rightClick("#nav-calendar");
    await expect($(MENU)).not.toExist();

    // Popping out from settings keeps the settings screen and nav selection intact
    await $("#nav-settings").click();
    await expect($("#settings")).toBeDisplayed();
    const opened = await mock("orca_popout_open", "tab-1");
    const reqRestore = await mock("orca_popout_request_restore", false);
    const ended = await mock("orca_popout_end", null);
    await rightClick("#nav-jira");
    await expect($(MENU)).toBeDisplayed();
    expect(await textsOf(`${MENU} > button`)).toEqual(["別ウィンドウで開く"]);
    await $(`${MENU} > button:nth-child(1)`).click();
    expect(await waitForCalls(opened, 1)).toMatchObject([{ tab: { tab: "feat:jira", project: "__feature__", content: { kind: "feature", feature: "jira" } } }]);
    await expect($("#settings")).toBeDisplayed();
    await expect($("#nav-settings")).toHaveAttribute("aria-current", "page");

    // Restoring requests the popout page first and falls back to orca_popout_end when unattached
    await rightClick("#nav-jira");
    await expect($(MENU)).toBeDisplayed();
    expect(await textsOf(`${MENU} > button`)).toEqual(["元のウィンドウに戻す"]);
    await $(`${MENU} > button:nth-child(1)`).click();
    expect(await waitForCalls(reqRestore, 1)).toEqual([{ tab: "feat:jira" }]);
    expect(await waitForCalls(ended, 1)).toEqual([{ tab: "feat:jira" }]);
    await expect($('#orca-ptabs .orca-ptab[data-feature="jira"]')).toExist();
  });

  it("fills every svg of the page with its shape from the name in data-svg", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await expect($("#nav-settings svg")).toHaveAttribute("data-svg", "settings");
    const empty = await browser.execute(() => [...document.querySelectorAll("svg[data-svg]")].filter((svg) => svg.childElementCount === 0 || !svg.getAttribute("viewBox")).map((svg) => svg.getAttribute("data-svg")));
    expect(empty).toEqual([]);
  });

  it("shows no update popover when this is the latest version", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await waitForCalls("check_update");
    await expect(popup()).not.toBeDisplayed();
    await expect(menu()).not.toBeDisplayed();
    await expect($("#nav-settings .nav-dot")).not.toExist();
    await expect($("#nav-settings")).toHaveAttribute("aria-label", "設定");
  });
});

describe("sidebar: the saved order and the number keys (A-5)", () => {
  const menu = (...entries: [string, boolean][]) => ({ side_menu_settings: { items: entries.map(([screen, enabled]) => ({ screen, enabled })) } });
  const shownIds = () =>
    browser.execute(() => [...document.querySelectorAll<HTMLElement>("#left-nav .nav-item")].filter((e) => e.offsetParent !== null).map((e) => e.id));
  const current = () => browser.execute(() => document.querySelector("#left-nav [aria-current='page']")?.id);
  // The key is dispatched on the page as the window would give it; the listener is on the document, in the capture phase.
  const press = (key: string, init: KeyboardEventInit = { metaKey: true }) =>
    browser.execute((k, i, once) => window.__e2e_once__(once) && document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...i })), key, init, onceId());
  const tip = async (id: string) => {
    await browser.execute((i, once) => window.__e2e_once__(once) && document.getElementById(i)!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })), id, onceId());
    await expect($(".tooltip")).toBeDisplayed();
    const text = await $(".tooltip").getText();
    await browser.execute((i, once) => window.__e2e_once__(once) && document.getElementById(i)!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })), id, onceId());
    return text;
  };
  const reordered = menu(["slack", true], ["mail", true], ["database", true], ["calendar", false], ["todo", true], ["orca", false], ["jira", false]);

  it("draws the saved order, and leaves out the screens that are off", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, claude_status: claudeReady, ...reordered });
    await browser.waitUntil(async () => (await shownIds()).join() === "nav-slack,nav-mail,nav-database,nav-todo");
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#left-nav .nav-item")].map((e) => e.id))).toEqual([
      "nav-slack", "nav-mail", "nav-database", "nav-calendar", "nav-todo", "nav-orca", "nav-jira",
    ]);
    await expect($("#nav-calendar")).not.toBeDisplayed();
    await expect($("#nav-orca")).not.toBeDisplayed();
    await expect($("#nav-jira")).not.toBeDisplayed();
  });

  it("gives the tooltip of each shown icon its number, and the ones that are off none", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady, ...reordered });
    await browser.waitUntil(async () => (await shownIds()).join() === "nav-slack,nav-mail,nav-database,nav-todo");
    expect(await tip("nav-slack")).toBe("Slack ⌘1");
    expect(await tip("nav-mail")).toBe("受信トレイ（未読 2 件） ⌘2");
    expect(await tip("nav-database")).toBe("データベース ⌘3");
    expect(await tip("nav-todo")).toBe("Todo ⌘4");
    expect(await browser.execute(() => document.getElementById("nav-orca")!.hasAttribute("data-shortcut"))).toBe(false);
    await expect($("#nav-slack")).toHaveAttribute("aria-label", "Slack");
  });

  it("numbers the icons ⌘1 to ⌘7 in the first order, and the tooltip of settings has none", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await browser.waitUntil(async () => (await browser.execute(() => document.getElementById("nav-jira")!.dataset.shortcut)) === "⌘7");
    expect(await tip("nav-orca")).toBe("開発 ⌘1");
    expect(await tip("nav-jira")).toBe("Jira ⌘7");
    expect(await tip("nav-settings")).toBe("設定");
  });

  it("switches to the screen at that place among the shown icons on ⌘ and a number", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, claude_status: claudeReady, ...reordered });
    await browser.waitUntil(async () => (await shownIds()).join() === "nav-slack,nav-mail,nav-database,nav-todo");
    await press("1");
    await browser.waitUntil(async () => (await current()) === "nav-slack");
    await press("3");
    await browser.waitUntil(async () => (await current()) === "nav-database");
    await press("4");
    await browser.waitUntil(async () => (await current()) === "nav-todo");
    await press("2");
    await browser.waitUntil(async () => (await current()) === "nav-mail");
  });

  it("does nothing for a number past the shown icons, for a key without ⌘ and for ⌘ with another modifier", async () => {
    await boot({ inbox: inbox(), slack_load: slackLoad, claude_status: claudeReady, ...reordered });
    await browser.waitUntil(async () => (await shownIds()).join() === "nav-slack,nav-mail,nav-database,nav-todo");
    await press("5");
    await press("6");
    await press("7");
    await press("1", {});
    await press("1", { metaKey: true, shiftKey: true });
    await press("1", { metaKey: true, altKey: true });
    await press("1", { metaKey: true, ctrlKey: true });
    // A press changes the screen within the same task, so none of the above moved it off the inbox, which is the second icon.
    expect(await current()).toBe("nav-mail");
    await press("3");
    await browser.waitUntil(async () => (await current()) === "nav-database");
  });

  it("does nothing for the calendar's number while the calendar is disabled for want of an account, and keeps the numbers of the others", async () => {
    await boot({ inbox: { ...inbox(), accounts: [] }, claude_status: claudeReady });
    await browser.waitUntil(async () => (await browser.execute(() => document.getElementById("nav-jira")!.dataset.shortcut)) === "⌘7");
    await expect($("#nav-calendar")).toBeDisabled();
    await press("3");
    await press("4");
    await browser.waitUntil(async () => (await current()) === "nav-todo");
  });
});

// Rust's side (Slack's Socket Mode, the pushes of the development screen) is a unit test (`side_menu.rs`).
describe("sidebar: the reads of a screen that is off (A-50)", () => {
  const SCREENS = ["orca", "mail", "calendar", "todo", "slack", "database", "jira"];
  const list = (on: string[]) => ({ items: SCREENS.map((screen) => ({ screen, enabled: screen === "mail" || on.includes(screen) })) });
  const TICK = 300;
  const reads = { calendar: ["calendar_week", "calendar_notices"], todo: ["todoist_cached", "todoist_load"], slack: ["slack_load"], orca: ["orca_overview", "orca_stream_open"] };
  const data = (extra: Record<string, unknown> = {}) => ({
    inbox: inbox(),
    claude_status: claudeReady,
    calendar_week: weekOfToday(),
    calendar_notices: [],
    todoist_load: todoData(),
    slack_load: slackLoad,
    orca_overview: orcaOverview([], []),
    orca_pairing_status: { paired: true },
    ...timers({ calendarNotice: TICK }),
    ...extra,
  });
  const callsOfAll = async (screens: (keyof typeof reads)[]) => Object.fromEntries(await Promise.all(screens.flatMap((s) => reads[s]).map(async (c) => [c, (await callsOf(c)).length])));
  const switchOf = (screen: string) => $(`#menu-items [data-screen="${screen}"] .switch`);
  async function openMenu() {
    await $("#nav-settings").click();
    await $("#settings-tab-menu").click();
    await waitForCount("#menu-items .menu-row", 7);
  }
  const press = async (screen: string, saved: unknown) => {
    await mock("side_menu_settings_set", saved);
    await switchOf(screen).click();
    await waitForCalls("side_menu_settings_set");
  };
  const visibilityChange = () => browser.execute((once) => window.__e2e_once__(once) && document.dispatchEvent(new Event("visibilitychange")), onceId());

  it("calls none of the reads of the screens that are off at the start, and the inbox still loads", async () => {
    await boot(data({ side_menu_settings: list([]) }));
    await waitForCalls("side_menu_settings");
    await waitForCalls("inbox");
    await browser.pause(TICK * 4);
    expect(await callsOfAll(["calendar", "todo", "slack", "orca"])).toEqual({ calendar_week: 0, calendar_notices: 0, todoist_cached: 0, todoist_load: 0, slack_load: 0, orca_overview: 0, orca_stream_open: 0 });
    await expect($("#nav-todo .nav-count")).not.toBeDisplayed();
  });

  it("reads each of them when every screen is on, as it did before the menu", async () => {
    await boot(data({ side_menu_settings: list(SCREENS) }));
    await waitForCalls("calendar_week");
    await waitForCalls("calendar_notices");
    await waitForCalls("todoist_cached");
    await waitForCalls("todoist_load");
    await waitForCalls("slack_load");
    await waitForCalls("orca_overview");
    await waitForCalls("orca_stream_open");
  });

  it("reads again when a screen is turned on in the メニュー tab, one screen at a time", async () => {
    await boot(data({ side_menu_settings: list([]) }));
    await waitForCalls("inbox");
    await openMenu();
    await press("todo", list(["todo"]));
    await waitForCalls("todoist_load");
    // The settings screen reads the workspaces itself (`slack_load`), so Slack's own read is told by the list.
    expect(await callsOfAll(["calendar", "orca"])).toEqual({ calendar_week: 0, calendar_notices: 0, orca_overview: 0, orca_stream_open: 0 });
    expect(await callsOf("slack_timeline")).toEqual([]);
    await press("slack", list(["todo", "slack"]));
    await waitForCalls("slack_timeline");
    expect(await callsOfAll(["calendar", "orca"])).toEqual({ calendar_week: 0, calendar_notices: 0, orca_overview: 0, orca_stream_open: 0 });
    await press("calendar", list(["todo", "slack", "calendar"]));
    await waitForCalls("calendar_week");
    await waitForCalls("calendar_notices");
    expect(await callsOfAll(["orca"])).toEqual({ orca_overview: 0, orca_stream_open: 0 });
    await press("orca", list(["todo", "slack", "calendar", "orca"]));
    await waitForCalls("orca_overview");
    await waitForCalls("orca_stream_open");
  });

  it("stops the notice's clock when the calendar is turned off, and takes the cards and the count away", async () => {
    const week = weekOfToday();
    await boot(data({ side_menu_settings: list(SCREENS), calendar_week: week }));
    await waitForCalls("calendar_notices", 2);
    await openMenu();
    await press("calendar", list(SCREENS.filter((s) => s !== "calendar")));
    await mock("calendar_notices", []);
    await mock("calendar_week", week);
    await browser.pause(TICK * 4);
    expect(await callsOfAll(["calendar"])).toEqual({ calendar_week: 0, calendar_notices: 0 });
    await expect($("#nav-calendar")).not.toBeDisplayed();
  });

  it("takes the Todo count out of the sidebar and the Dock badge when Todo is turned off, and reads no more", async () => {
    await boot(data({ side_menu_settings: list(SCREENS) }));
    await waitForText("#nav-todo .nav-count", "1");
    await openMenu();
    await press("todo", list(SCREENS.filter((s) => s !== "todo")));
    await expect($("#nav-todo .nav-count")).not.toBeDisplayed();
    const badges = (await callsOf("set_badge")) as { count: number; upcoming: number[] }[];
    expect(badges[badges.length - 1]).toEqual({ count: 2, upcoming: [] });
    await mock("todoist_load", todoData());
    await mock("todoist_cached", null);
    await visibilityChange();
    await browser.pause(300);
    expect(await callsOfAll(["todo"])).toEqual({ todoist_cached: 0, todoist_load: 0 });
    await press("todo", list(SCREENS));
    await waitForCalls("todoist_load");
    await waitForText("#nav-todo .nav-count", "1");
  });

  it("answers no event of Socket Mode and reads no list while Slack is off", async () => {
    await boot(data({ side_menu_settings: list(SCREENS) }));
    await waitForCalls("slack_load");
    const timelineCalls = await mock("slack_timeline", timeline([]));
    await emitEvent("slack-timeline-dirty");
    await waitForCalls(timelineCalls);
    await openMenu();
    await press("slack", list(SCREENS.filter((s) => s !== "slack")));
    const off = await mock("slack_timeline", timeline([]));
    await emitEvent("slack-timeline-dirty");
    await emitEvent("slack-socket-status", socketStatus("connected"));
    await browser.pause(500);
    expect(await callsOf(off)).toEqual([]);
    const loaded = await mock("slack_load", slackLoad);
    await press("slack", list(SCREENS));
    await waitForCalls(loaded);
    await waitForCalls(off);
  });

  it("refuses a request to open a preview (A-45) while the development screen is off, and checks nothing in Rust", async () => {
    await boot(data({ side_menu_settings: list([]), orca_preview_check: null }));
    await waitForCalls("inbox");
    expect(await askScreen("write", "preview-open", { path: "/work/example-app", relative: "page.html" })).toEqual({ ok: false, error: "開発の画面がメニューで OFF になっています" });
    expect(await callsOf("orca_preview_check")).toEqual([]);
  });

  it("closes the connections of the development screen's streams when it is turned off", async () => {
    await boot(data({ side_menu_settings: list(SCREENS) }));
    await waitForCalls("orca_stream_open");
    await openMenu();
    expect(await callsOf("orca_stream_close")).toEqual([]);
    await press("orca", list(SCREENS.filter((s) => s !== "orca")));
    expect(await waitForCalls("orca_stream_close")).toEqual([{ environment: null }]);
    const overview = await mock("orca_overview", orcaOverview([], []));
    const open = await mock("orca_stream_open", null);
    await press("orca", list(SCREENS));
    await waitForCalls(overview);
    await waitForCalls(open);
  });
});

describe("sidebar: the lines of the headers of the left pane meet those of each screen (A-5, A-23)", () => {
  // The first row is #orca-header on the left and #orca-ptabbar on the right; the second is the first .feat-head on the left and the screen's own headers on the right.
  const screens = [
    ["development", "#nav-orca", [".orca-tabbar"]],
    ["mail", "#nav-mail", ["#inbox-header"]],
    ["calendar", "#nav-calendar", ["#cal-bar"]],
    ["Todo", "#nav-todo", ["#todo-nav-head", "#todo-body > header"]],
    ["Slack", "#nav-slack", ["#slack-header"]],
    ["database", "#nav-database", ["#database-side-head", "#database-header"]],
    ["Jira", "#nav-jira", ["#jira-side-head", "#jira-main-head"]],
  ] as const;

  for (const [name, nav, seconds] of screens) {
    it(`puts the bottom line of both rows of headers level with the ${name} screen's`, async () => {
      await boot({ inbox: inbox(), calendar_week: weekOfToday(), todoist_load: todoData(), slack_load: slackLoad, database_profiles: [databaseProfile("p1", "Example direct")], orca_overview: orcaOverview([]), claude_status: claudeReady });
      await $(nav).click();
      await expect($(nav)).toHaveAttribute("aria-current", "page");
      for (const selector of seconds) await expect($(selector)).toBeDisplayed();
      const bottoms = await browser.execute(
        (list) => {
          const bottom = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().bottom;
          return { header: bottom("#orca-header"), tabs: bottom("#orca-ptabbar"), head: bottom("#left-nav .feat-head"), seconds: list.map(bottom) };
        },
        [...seconds],
      );
      expect(bottoms.tabs).toBe(bottoms.header);
      expect(bottoms.head - bottoms.header).toBe(32);
      expect(bottoms.seconds).toEqual(seconds.map(() => bottoms.header + 44));
    });
  }
});

describe("sidebar: the button that closes a list (A-23)", () => {
  const shown = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>(".list-toggle")].filter((b) => b.offsetParent !== null).length);

  it("shows the shared left-pane toggle on every screen, plus the screen's own toggle on calendar only", async () => {
    await boot({ inbox: inbox(), calendar_week: weekOfToday(), todoist_load: todoData(), slack_load: slackLoad, claude_status: claudeReady });
    for (const nav of ["#nav-mail", "#nav-slack", "#nav-settings", "#nav-todo"]) {
      await $(nav).click();
      await expect($(nav)).toHaveAttribute("aria-current", "page");
      expect(await shown()).toBe(1);
    }
    await $("#nav-calendar").click();
    await expect($("#nav-calendar")).toHaveAttribute("aria-current", "page");
    await expect($("#cal-bar-toggle")).toBeDisplayed();
    expect(await shown()).toBe(2);
  });
});

describe("sidebar: no account icons", () => {
  const exists = (selector: string) => browser.execute((q) => document.querySelector(q) !== null, selector);
  const noTrays = async () => [await exists("#account-list"), await exists("#slack-workspace-list"), await exists("#orca-list .tray")];
  const messages = () => [timelineMessage(slackTs(5, 1), "Alice Example", "dev", "Please review the deploy notes.")];

  async function start(fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_timeline: timeline(messages()), claude_status: claudeReady, calendar_week: weekOfToday(), ...fixtures });
    await $("#nav-mail").click();
    await waitForCount("#unread-threads li", 2);
  }

  it("has no tray on the inbox, the calendar, Todo, Slack and the settings", async () => {
    await start();
    expect(await noTrays()).toEqual([false, false, false]);
    for (const [button, screen] of [["#nav-calendar", "#calendar"], ["#nav-todo", "#todo"], ["#nav-slack", "#slack-screen"], ["#nav-settings", "#settings"]]) {
      await $(button).click();
      await expect($(screen)).toBeDisplayed();
      expect(await noTrays()).toEqual([false, false, false]);
    }
  });

  it("keeps the sidebar beside the mail detail modal, with no tray", async () => {
    await start();
    await mock("thread", threadDetail("First unread", "Hello", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($(".detail-modal-scrim")).toBeDisplayed();
    await expect($("#nav-mail")).toBeDisplayed();
    expect(await noTrays()).toEqual([false, false, false]);
  });
});

describe("orca dock: AI usage tiles (A-48, #1763, #1810)", () => {
  const r1 = later(3);
  const r2 = later(2);
  const r3 = later(5);
  const r4 = later(4);
  const answer = (): AiUsageAll =>
    usageAll(
      [
        account({ accountUuid: "u1", email: "Claude@Example.com", plan: "Max", profiles: ["work", "side"], usedPercent: 42, resetsAt: r1, machines: ["Studio", "Laptop"] }),
        account({ accountUuid: "u2", email: "home@example.com", plan: null, profiles: ["home"], usedPercent: 83, resetsAt: r2, machines: ["Laptop"] }),
        account({ accountUuid: "u3", email: "only@example.com", plan: "Pro", profiles: [], usedPercent: 10, resetsAt: r3, machines: ["Studio"] }),
      ],
      { usedPercent: 67, resetsAt: r4, machines: ["Studio"] },
    );
  const start = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), claude_status: claudeReady, ai_usage_all: answer(), ...fixtures });
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
  };
  const drawn = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#ai-usage > *")].map((e) => {
        if (e.classList.contains("orca-dock-head")) return e.textContent;
        return [e.querySelector(".ai-name-text")!.textContent, e.querySelector(".ai-login") ? "●" : ""].join(" ").trim();
      }),
    );
  const lines = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>(".ai-account")].map((box) => {
        const tile = box.querySelector<HTMLElement>(".ai-tile")!;
        const stat = tile.querySelector(".ai-stat");
        return {
          key: tile.dataset.key,
          hot: box.classList.contains("hot"),
          toggle: box.querySelector(".ai-toggle")?.getAttribute("aria-expanded") ?? null,
          row: [...tile.querySelector<HTMLElement>(".ai-row")!.children].map((c) => c.className),
          rowWhen: tile.querySelector(".ai-row > .ai-reset")?.textContent ?? null,
          rowPct: tile.querySelector(".ai-row > .ai-pct")?.textContent ?? null,
          stat: stat ? { label: stat.querySelector(".ai-stat-label")!.textContent, labelClasses: [...stat.querySelector(".ai-stat-label")!.classList], pct: stat.querySelector(".ai-pct")!.textContent, pctClasses: [...stat.querySelector(".ai-pct")!.classList] } : null,
          chips: [...box.querySelectorAll(".ai-detail .ai-profiles > .ai-profile")].map((c) => c.textContent),
          chipRows: box.querySelectorAll(".ai-profiles").length,
          subs: [...box.querySelectorAll<HTMLElement>(".ai-detail .ai-sub")].map((sub) => ({
            order: [...sub.children].map((c) => c.classList[0]),
            label: sub.querySelector(".ai-sub-label")!.textContent,
            when: sub.querySelector(".ai-reset")!.textContent,
            pct: sub.querySelector(".ai-pct")!.textContent,
            pctClasses: [...sub.querySelector(".ai-pct")!.classList],
          })),
          parts: [...box.children].map((c) => c.classList[0]),
        };
      }),
    );
  const toggleOf = (key: string) => $(`.ai-account[data-account="${key}"] .ai-toggle`);
  const openAccounts = async (...keys: string[]) => {
    for (const key of keys) await toggleOf(key).click();
  };
  const tileOf = (key: string) => $(`.ai-tile[data-key="${key}"]`);
  const popupRows = () =>
    browser.execute(() => [...document.querySelectorAll("#account-popup .popup-kv-row")].map((r) => [r.querySelector(".popup-kv-key")!.textContent, r.querySelector(".popup-kv-val")!.textContent]));

  it("draws a row with the address for each Claude account and its Week under it (with no profile chips), then one for Antigravity, inside #orca-dock and not #left-nav", async () => {
    await start();
    await waitForCount(".ai-tile", 4);
    await expect($("#left-nav #ai-usage")).not.toExist();
    await expect($("#orca-dock")).toBeDisplayed();
    await expect($("#ai-usage > .orca-dock-head > .orca-dock-fold > svg")).toExist();
    expect(
      await browser.execute(() => document.querySelector("#ai-usage > .orca-dock-head > .orca-dock-fold > svg")!.innerHTML !== document.querySelector('.ai-tile[data-kind="antigravity"] .ai-icon svg')!.innerHTML),
    ).toBe(true);
    // Each account opens with a chevron that CSS turns, not with a character.
    expect(await browser.execute(() => document.querySelectorAll("#ai-usage .ai-toggle > svg").length)).toBe(4);
    expect(await browser.execute(() => document.querySelectorAll('#ai-usage .ai-tile[data-kind="claude"] .ai-icon svg').length)).toBe(3);
    expect(await browser.execute(() => document.querySelectorAll('#ai-usage .ai-tile[data-kind="antigravity"] .ai-icon svg').length)).toBe(1);
    expect(await drawn()).toEqual(["AI 使用量", "Claude@Example.com ●", "home@example.com", "only@example.com", "Antigravity"]);
    expect((await lines()).map((t) => [t.key, t.toggle, t.parts, t.row])).toEqual([
      ["claude:u1", "false", ["ai-head"], ["ai-icon", "ai-name"]],
      ["claude:u2", "false", ["ai-head"], ["ai-icon", "ai-name"]],
      ["claude:u3", "false", ["ai-head"], ["ai-icon", "ai-name"]],
      ["antigravity", "false", ["ai-head"], ["ai-icon", "ai-name"]],
    ]);
    await openAccounts("claude:u1", "claude:u2", "claude:u3", "antigravity");
    const ordered = ["ai-sub-label", "ai-reset", "ai-pct"];
    expect(await lines()).toEqual([
      {
        key: "claude:u1",
        hot: false,
        toggle: "true",
        row: ["ai-icon", "ai-name"],
        rowWhen: null,
        rowPct: null,
        stat: null,
        chips: [],
        chipRows: 0,
        subs: [{ order: ordered, label: "Week", when: formatLocal(r1), pct: "42%", pctClasses: ["ai-pct"] }],
        parts: ["ai-head", "ai-detail"],
      },
      {
        key: "claude:u2",
        hot: true,
        toggle: "true",
        row: ["ai-icon", "ai-name"],
        rowWhen: null,
        rowPct: null,
        stat: null,
        chips: [],
        chipRows: 0,
        subs: [{ order: ordered, label: "Week", when: formatLocal(r2), pct: "83%", pctClasses: ["ai-pct", "hot"] }],
        parts: ["ai-head", "ai-detail"],
      },
      {
        key: "claude:u3",
        hot: false,
        toggle: "true",
        row: ["ai-icon", "ai-name"],
        rowWhen: null,
        rowPct: null,
        stat: null,
        chips: [],
        chipRows: 0,
        subs: [{ order: ordered, label: "Week", when: formatLocal(r3), pct: "10%", pctClasses: ["ai-pct"] }],
        parts: ["ai-head", "ai-detail"],
      },
      {
        key: "antigravity",
        hot: false,
        toggle: "true",
        row: ["ai-icon", "ai-name"],
        rowWhen: null,
        rowPct: null,
        stat: null,
        chips: [],
        chipRows: 0,
        subs: [{ order: ordered, label: "Week", when: formatLocal(r4), pct: "67%", pctClasses: ["ai-pct"] }],
        parts: ["ai-head", "ai-detail"],
      },
    ]);
    expect(await footerRight()).toEqual(["app-version", "nav-settings"]);
    await expect($("#claude-btn")).not.toExist();
  });

  it("draws 80% and over in orange, and no other number", async () => {
    await start({ ai_usage_all: usageAll([account({ accountUuid: "u1", usedPercent: 79 }), account({ accountUuid: "u2", usedPercent: 80 }), account({ accountUuid: "u3", usedPercent: 95 })]) });
    await waitForCount(".ai-tile", 3);
    await openAccounts("claude:u1", "claude:u2", "claude:u3");
    expect(await browser.execute(() => [...document.querySelectorAll(".ai-pct.hot")].map((n) => n.textContent))).toEqual(["80%", "95%"]);
    await tileOf("claude:u2").click();
    expect(await browser.execute(() => [...document.querySelectorAll("#account-popup .popup-kv-val b.hot")].map((n) => n.textContent))).toEqual(["80%"]);
  });

  it("puts the login dot on the tile whose address claude_status names, the case of the address ignored", async () => {
    await start();
    await waitForCount(".ai-tile", 4);
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".ai-tile")].filter((t) => t.querySelector(".ai-login")).map((t) => t.dataset.key))).toEqual(["claude:u1"]);
    await expect(tileOf("claude:u1")).toHaveAttribute("aria-label", "Claude: Claude@Example.com（ログイン中）");
    await expect(tileOf("claude:u2")).toHaveAttribute("aria-label", "Claude: home@example.com");
  });

  it("moves the login dot with claude_status, and takes it away with an API key", async () => {
    await start({ claude_status: { ...claudeReady, email: "home@example.com" } });
    await waitForCount(".ai-tile", 4);
    expect(await drawn()).toContain("home@example.com ●");
    await start({ claude_status: claudeKeyReady });
    await waitForCount(".ai-tile", 4);
    expect((await drawn()).filter((t) => t?.endsWith("●"))).toEqual([]);
  });

  it("opens the popup of a Claude account beside #orca-list (clamped inside the window), with its address, plan, state and rows, and closes it on a second press", async () => {
    await start();
    await waitForCount(".ai-tile", 4);
    const tile = tileOf("claude:u1");
    await tile.click();
    const popup = $("#account-popup");
    await expect(popup).toBeDisplayed();
    await expect(tile).toHaveAttribute("aria-expanded", "true");
    await expect(popup.$(".popup-email")).toHaveText("Claude@Example.com");
    await expect(popup.$(".popup-plan")).toHaveText("Claude ・ Max プラン");
    await expect(popup.$(".status")).toHaveText("ログイン中");
    expect(await popupRows()).toEqual([["Week", "42%"], ["Limit", formatLocal(r1)], ["プロファイル", "work・side"], ["PC", "Studio、Laptop"]]);
    await expect(popup.$("button=設定を開く")).toBeDisplayed();
    const [top, bottom, left, right, listRight, width, height] = await browser.execute(() => {
      const box = document.getElementById("account-popup")!.getBoundingClientRect();
      return [box.top, box.bottom, box.left, box.right, document.getElementById("orca-list")!.getBoundingClientRect().right, innerWidth, innerHeight];
    });
    expect(top).toBeGreaterThanOrEqual(8);
    expect(bottom).toBeLessThanOrEqual(height - 8 + 1);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(right).toBeLessThanOrEqual(width - 8 + 1);
    expect(Math.round(left - listRight)).toBe(8);
    const clamped = await browser.execute(() => {
      const list = document.getElementById("orca-list")!;
      list.style.width = `${innerWidth - 100}px`;
      window.dispatchEvent(new Event("resize"));
      const box = document.getElementById("account-popup")!.getBoundingClientRect();
      list.style.width = "";
      window.dispatchEvent(new Event("resize"));
      return { left: box.left, right: box.right, width: innerWidth };
    });
    expect(clamped.left).toBeGreaterThanOrEqual(8);
    expect(clamped.right).toBeLessThanOrEqual(clamped.width - 8 + 1);
    // The tooltip would land on the popup, so the tile shows none while it is open (the tooltip waits 300 ms).
    await $("#nav-mail").moveTo();
    await tile.moveTo();
    await browser.pause(600);
    await expect($(".tooltip")).not.toBeDisplayed();
    await tile.click();
    await expect(popup).not.toBeDisplayed();
    await expect(tile).toHaveAttribute("aria-expanded", "false");
  });

  it("shows an account that is not the one in use as 未使用, with only Claude when it has no plan, and a dash for no profile", async () => {
    await start();
    await waitForCount(".ai-tile", 4);
    await tileOf("claude:u2").click();
    await expect($("#account-popup .popup-plan")).toHaveText("Claude");
    await expect($("#account-popup .status")).toHaveText("未使用");
    await expect($("#account-popup .status")).toHaveElementClass("off");
    await tileOf("claude:u3").click();
    await expect($("#account-popup .popup-email")).toHaveText("only@example.com");
    expect(await popupRows()).toEqual([["Week", "10%"], ["Limit", formatLocal(r3)], ["プロファイル", "—"], ["PC", "Studio"]]);
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>('.ai-tile[aria-expanded="true"]')].map((t) => t.dataset.key))).toEqual(["claude:u3"]);
  });

  it("opens the popup of Antigravity with its Week, Limit and PCs only when it has no session and no dayBudget, and 設定を開く opens its tab", async () => {
    await start();
    await waitForCount(".ai-tile", 4);
    await tileOf("antigravity").click();
    const popup = $("#account-popup");
    await expect(popup.$(".popup-email")).toHaveText("Antigravity");
    await expect(popup.$(".status")).not.toExist();
    expect(await popupRows()).toEqual([["Week", "67%"], ["Limit", formatLocal(r4)], ["PC", "Studio"]]);
    await popup.$("button=設定を開く").click();
    await expect($("#ai-settings-pane")).toBeDisplayed();
    await expect($("#ai-settings-tab-antigravity")).toHaveAttribute("aria-selected", "true");
    await expect($("#settings-panel-antigravity")).toBeDisplayed();
    await expect(popup).not.toBeDisplayed();
  });

  it("closes the popup with Escape, with a press outside it, when the Orca list pane closes, and when the screen changes", async () => {
    await start();
    await waitForCount(".ai-tile", 4);
    const popup = $("#account-popup");
    await tileOf("claude:u1").click();
    await expect(popup).toBeDisplayed();
    await browser.keys("Escape");
    await expect(popup).not.toBeDisplayed();
    await tileOf("claude:u1").click();
    await expect(popup).toBeDisplayed();
    // WebDriver's click sends no pointerdown, so the press is dispatched as a mouse makes it.
    await browser.execute(() => document.getElementById("orca-header")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })));
    await expect(popup).not.toBeDisplayed();
    await tileOf("claude:u1").click();
    await expect(popup).toBeDisplayed();
    await $("#orca-list-toggle").click();
    await expect(popup).not.toBeDisplayed();
    await expect(tileOf("claude:u1")).toHaveAttribute("aria-expanded", "false");
    await $("#orca-ptab-list-toggle").click();
    await tileOf("claude:u1").click();
    await expect(popup).toBeDisplayed();
    await $("#nav-todo").click();
    await expect(popup).not.toBeDisplayed();
    await expect(tileOf("claude:u1")).toHaveAttribute("aria-expanded", "false");
  });

  it("reads ai_usage_all by the period, and draws the new answer in the tiles and in the open popup, until the account leaves it", async () => {
    await start({ machine_resources: [], ...timers({ aiUsage: 300, machineResources: 600_000 }) });
    await waitForCount(".ai-tile", 4);
    await openAccounts("claude:u1");
    await tileOf("claude:u1").click();
    const next = answer();
    next.claudeAccounts[0] = { ...next.claudeAccounts[0], usedPercent: 91 };
    await mock("ai_usage_all", next);
    await waitForText("#ai-usage", "91%");
    await expect(toggleOf("claude:u1")).toHaveAttribute("aria-expanded", "true");
    expect(await popupRows()).toEqual([["Week", "91%"], ["Limit", formatLocal(r1)], ["プロファイル", "work・side"], ["PC", "Studio、Laptop"]]);
    await expect(tileOf("claude:u1")).toHaveAttribute("aria-expanded", "true");
    await mock("ai_usage_all", usageAll(next.claudeAccounts.slice(1), null));
    await waitForCount(".ai-tile", 2);
    await expect($("#account-popup")).not.toBeDisplayed();
    expect((await drawn())[0]).toBe("AI 使用量");
    expect(await drawn()).toHaveLength(3);
    await mock("ai_usage_all", usageAll([], null));
    await waitForCount(".ai-tile", 0);
    await expect($("#ai-usage")).toBeDisplayed();
    await expect($("#orca-dock")).toBeDisplayed();
    await expect($("#ai-usage-settings-btn")).toBeDisplayed();
  });

  it("keeps the open popup's nodes and focus across a periodic read with the same answer, so Escape returns focus to the tile", async () => {
    const data = answer();
    await start({ ai_usage_all: data, ...timers({ aiUsage: 300, machineResources: 600_000 }) });
    await waitForCount(".ai-tile", 4);
    await tileOf("claude:u1").click();
    await expect($("#account-popup")).toBeDisplayed();
    await browser.execute(() => {
      const btn = document.querySelector<HTMLElement>("#account-popup button")!;
      btn.dataset.same = "1";
      btn.focus();
    });
    expect(await browser.execute(() => document.activeElement === document.querySelector("#account-popup button"))).toBe(true);
    const polled = await mock("ai_usage_all", data);
    // The second read can start only after the first has finished drawUsage().
    await waitForCalls(polled, 2);
    expect(await browser.execute(() => {
      const btn = document.querySelector<HTMLElement>("#account-popup button");
      return { same: btn?.dataset.same ?? null, focused: document.activeElement === btn };
    })).toEqual({ same: "1", focused: true });
    await browser.keys("Escape");
    await expect($("#account-popup")).not.toBeDisplayed();
    expect(await browser.execute(() => (document.activeElement as HTMLElement | null)?.dataset.key ?? null)).toBe("claude:u1");
  });

  it("reads ai_usage_all one at a time, and reads nothing while the window is hidden", async () => {
    await start(timers({ aiUsage: 100, machineResources: 600_000 }));
    await waitForCount(".ai-tile", 4);
    const polled = await mock("ai_usage_all", holds);
    await waitForCalls(polled);
    await browser.pause(300);
    expect(await callsOf(polled)).toHaveLength(1);
    await release(polled, answer());
    await waitForCalls(polled, 2);
    await release(polled, answer());

    await browser.execute(() => Object.defineProperty(document, "hidden", { get: () => true, configurable: true }));
    const hiddenMock = await mock("ai_usage_all", answer());
    await browser.pause(350);
    expect(await callsOf(hiddenMock)).toEqual([]);
    await browser.execute(() => Object.defineProperty(document, "hidden", { get: () => false, configurable: true }));
    await waitForCalls(hiddenMock);
  });

  it("reads neither machine_resources nor ai_usage_all while the development screen is not shown, and reads both at once when it is shown", async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady, ai_usage_all: answer(), machine_resources: [], ...timers({ aiUsage: 100, machineResources: 100 }) });
    await $("#nav-mail").click();
    await expect($("#orca-work")).not.toBeDisplayed();
    const wait = (ms: number) => browser.execute((n) => new Promise<void>((done) => setTimeout(done, n)), ms);
    const usageOff = await mock("ai_usage_all", answer());
    const machinesOff = await mock("machine_resources", []);
    await wait(400);
    expect(await callsOf(usageOff)).toEqual([]);
    expect(await callsOf(machinesOff)).toEqual([]);
    await $("#nav-orca").click();
    await waitForCalls(usageOff);
    await waitForCalls(machinesOff);
    await $("#nav-mail").click();
    await expect($("#orca-work")).not.toBeDisplayed();
    const usage = await mock("ai_usage_all", answer());
    const machines = await mock("machine_resources", []);
    await wait(400);
    expect(await callsOf(usage)).toEqual([]);
    expect(await callsOf(machines)).toEqual([]);
    await $("#nav-orca").click();
    await waitForCalls(usage);
    await waitForCalls(machines);
  });

  it("draws the heading in the form of the feature headings (32px) with fold and settings buttons, and folds the accounts and closes the popup when pressed", async () => {
    await start();
    await waitForCount(".ai-tile", 4);
    const shape = await browser.execute(() => {
      const head = document.querySelector<HTMLElement>("#ai-usage > .orca-dock-head")!;
      const fold = head.querySelector<HTMLElement>(".orca-dock-fold")!;
      const gear = head.querySelector<HTMLElement>("#ai-usage-settings-btn")!;
      const feat = document.querySelector<HTMLElement>("#left-nav .feat-head")!;
      const dock = getComputedStyle(document.getElementById("orca-dock")!);
      const rows = [...document.querySelectorAll<HTMLElement>(".ai-account")].map((r) => getComputedStyle(r));
      const tile = getComputedStyle(document.querySelector<HTMLElement>(".ai-tile")!);
      return {
        tag: head.tagName,
        foldTag: fold.tagName,
        gearTag: gear.tagName,
        feat: head.classList.contains("feat-head"),
        expanded: fold.getAttribute("aria-expanded"),
        chevron: fold.querySelectorAll(".ai-fold-chevron > svg").length,
        sameHeight: head.getBoundingClientRect().height === feat.getBoundingClientRect().height,
        ground: getComputedStyle(head).backgroundColor === getComputedStyle(feat).backgroundColor,
        headLine: [getComputedStyle(head).borderBottomWidth, getComputedStyle(head).borderBottomColor === getComputedStyle(feat).borderBottomColor],
        dockLine: [dock.borderTopWidth, dock.borderTopColor === getComputedStyle(feat.parentElement!).borderBottomColor],
        rowLines: rows.map((r) => r.borderBottomWidth),
        radii: [...rows.map((r) => r.borderRadius), tile.borderRadius],
      };
    });
    expect(shape).toEqual({
      tag: "DIV",
      foldTag: "BUTTON",
      gearTag: "BUTTON",
      feat: true,
      expanded: "true",
      chevron: 1,
      sameHeight: true,
      ground: true,
      headLine: ["1px", true],
      dockLine: ["2px", true],
      rowLines: ["1px", "1px", "1px", "0px"],
      radii: ["0px", "0px", "0px", "0px", "0px"],
    });
    await openAccounts("claude:u1");
    await tileOf("claude:u2").click();
    await expect($("#account-popup")).toBeDisplayed();
    // Pressing the fold button folds the section and closes the popup.
    await $("#ai-usage .orca-dock-fold").click();
    await expect($("#ai-usage .orca-dock-fold")).toHaveAttribute("aria-expanded", "false");
    await expect($("#ai-usage")).toHaveElementClass("folded");
    expect(await drawn()).toEqual(["AI 使用量"]);
    await expect($("#account-popup")).not.toBeDisplayed();
    // Pressing again reopens it, preserving which accounts were open.
    await $("#ai-usage .orca-dock-fold").click();
    await expect($("#ai-usage .orca-dock-fold")).toHaveAttribute("aria-expanded", "true");
    expect(await drawn()).toHaveLength(5);
    expect((await lines()).map((t) => [t.key, t.toggle])).toEqual([["claude:u1", "true"], ["claude:u2", "false"], ["claude:u3", "false"], ["antigravity", "false"]]);
  });

  it("opens an account with its own button (closed at first), showing the Week and the 5hour with no profile chips, and keeps the address row for the popup", async () => {
    const s1 = Math.floor(Date.now() / 1000) + 2 * 3600;
    await start({ ai_usage_all: usageAll([account({ accountUuid: "u1", email: "one@example.com", profiles: ["work"], usedPercent: 13, resetsAt: r1, session: { usedPercent: 30, resetsAt: s1 } })], null) });
    await waitForCount(".ai-tile", 1);
    const toggle = toggleOf("claude:u1");
    await expect(toggle).toHaveAttribute("aria-label", "one@example.com の詳細");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect($(".ai-detail")).not.toExist();
    expect(await browser.execute(() => document.querySelectorAll("#ai-usage button button").length)).toBe(0);
    await browser.execute(() => {
      const button = document.querySelector<HTMLElement>(".ai-toggle")!;
      button.focus();
      button.click();
    });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect($(".ai-detail")).toBeDisplayed();
    const [row] = await lines();
    expect([row.chips, row.subs.map((x) => [x.label, x.when, x.pct])]).toEqual([[], [["Week", formatLocal(r1), "13%"], ["5hour", formatLocalTime(s1), "30%"]]]);
    expect(await browser.execute(() => (document.activeElement as HTMLElement | null)?.dataset.focus ?? null)).toBe("toggle:claude:u1");
    await expect($("#account-popup")).not.toBeDisplayed();
    await tileOf("claude:u1").click();
    await expect($("#account-popup")).toBeDisplayed();
    await expect($("#account-popup .popup-email")).toHaveText("one@example.com");
    await expect(tileOf("claude:u1")).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect($(".ai-detail")).not.toExist();
    await expect($("#account-popup")).toBeDisplayed();
  });

  it("colours the row of an account whose Week or 5hour is 80 and over, and of Antigravity at 80 and over, whether it is opened or not", async () => {
    const s1 = Math.floor(Date.now() / 1000) + 2 * 3600;
    await start({
      ai_usage_all: usageAll(
        [
          account({ accountUuid: "u1", usedPercent: 85, resetsAt: r1, session: { usedPercent: 10, resetsAt: s1 } }),
          account({ accountUuid: "u2", usedPercent: 10, resetsAt: r2, session: { usedPercent: 90, resetsAt: s1 } }),
          account({ accountUuid: "u3", usedPercent: 79, resetsAt: r3, session: { usedPercent: 79, resetsAt: s1 } }),
          account({ accountUuid: "u4", usedPercent: 80, resetsAt: r3, session: null }),
        ],
        { usedPercent: 80, resetsAt: r4, machines: ["Studio"] },
      ),
    });
    await waitForCount(".ai-tile", 5);
    const hots = async () => (await lines()).filter((t) => t.hot).map((t) => t.key);
    expect(await hots()).toEqual(["claude:u1", "claude:u2", "claude:u4", "antigravity"]);
    await openAccounts("claude:u1", "claude:u2", "claude:u3");
    expect(await hots()).toEqual(["claude:u1", "claude:u2", "claude:u4", "antigravity"]);
    await expect($('.ai-account[data-account="claude:u3"]')).not.toHaveElementClass("hot");
  });

  it("draws the 5-hour session row in the tile and popup only for accounts with session, coloured by 30-minute pace thresholds (#2385)", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    // Elapsed ~1h15m (remaining 3h45m) -> slot 2 (redOver 20%, green <= 10%, orange 11..20%, red 21%+)
    const s1h15 = nowSec + 3 * 3600 + 45 * 60;
    // Elapsed ~15m (remaining 4h45m) -> slot 0 (redOver 10%, green 1..10%, red 11%+)
    const s15m = nowSec + 4 * 3600 + 45 * 60;
    await start({
      ai_usage_all: usageAll(
        [
          account({ accountUuid: "u1", profiles: ["work"], usedPercent: 13, resetsAt: r1, session: { usedPercent: 21, resetsAt: s1h15 } }),
          account({ accountUuid: "u2", profiles: ["side"], usedPercent: 24, resetsAt: r2, session: { usedPercent: 15, resetsAt: s1h15 } }),
          account({ accountUuid: "u3", profiles: ["ok"], usedPercent: 10, resetsAt: r3, session: { usedPercent: 10, resetsAt: s15m } }),
          account({ accountUuid: "u4", profiles: ["zero"], usedPercent: 40, resetsAt: r3, session: { usedPercent: 0, resetsAt: null } }),
          account({ accountUuid: "u5", profiles: ["none"], usedPercent: 10, resetsAt: r3, session: null }),
        ],
        { usedPercent: 46, resetsAt: r4, machines: ["Studio"] },
      ),
    });
    await waitForCount(".ai-tile", 6);
    await openAccounts("claude:u1", "claude:u2", "claude:u3", "claude:u4", "claude:u5");
    const levelClass = (classes: string[]) => classes.find((c) => c.startsWith("ai-level-")) ?? null;
    const subsOf = async () => (await lines()).map((t) => [t.key, t.subs.map((x) => [x.label, x.when, x.pct, levelClass(x.pctClasses)])]);
    expect(await subsOf()).toEqual([
      ["claude:u1", [["Week", formatLocal(r1), "13%", null], ["5hour", formatLocalTime(s1h15), "21%", "ai-level-out"]]],
      ["claude:u2", [["Week", formatLocal(r2), "24%", null], ["5hour", formatLocalTime(s1h15), "15%", "ai-level-low"]]],
      ["claude:u3", [["Week", formatLocal(r3), "10%", null], ["5hour", formatLocalTime(s15m), "10%", "ai-level-cutting"]]],
      ["claude:u4", [["Week", formatLocal(r3), "40%", null], ["5hour", "", "0%", "ai-level-intact"]]],
      ["claude:u5", [["Week", formatLocal(r3), "10%", null]]],
      ["antigravity", []],
    ]);

    await tileOf("claude:u1").click();
    expect(await popupRows()).toEqual([
      ["5hour", `21%${formatLocalTime(s1h15)} まで`],
      ["Week", "13%"],
      ["Limit", formatLocal(r1)],
      ["プロファイル", "work"],
      ["PC", "my-mac"],
    ]);
    expect(await browser.execute(() => [...document.querySelectorAll("#account-popup .popup-kv-val b.ai-level-out")].map((n) => n.textContent))).toEqual(["21%"]);

    await tileOf("claude:u2").click();
    expect(await popupRows()).toEqual([
      ["5hour", `15%${formatLocalTime(s1h15)} まで`],
      ["Week", "24%"],
      ["Limit", formatLocal(r2)],
      ["プロファイル", "side"],
      ["PC", "my-mac"],
    ]);
    expect(await browser.execute(() => [...document.querySelectorAll("#account-popup .popup-kv-val b.ai-level-low")].map((n) => n.textContent))).toEqual(["15%"]);

    await tileOf("claude:u3").click();
    expect(await browser.execute(() => [...document.querySelectorAll("#account-popup .popup-kv-val b.ai-level-cutting")].map((n) => n.textContent))).toEqual(["10%"]);

    await tileOf("claude:u4").click();
    expect(await popupRows()).toEqual([
      ["5hour", "0%"],
      ["Week", "40%"],
      ["Limit", formatLocal(r3)],
      ["プロファイル", "zero"],
      ["PC", "my-mac"],
    ]);
    expect(await browser.execute(() => [...document.querySelectorAll("#account-popup .popup-kv-val b.ai-level-intact")].map((n) => n.textContent))).toEqual(["0%"]);

    await tileOf("claude:u5").click();
    expect(await popupRows()).toEqual([
      ["Week", "10%"],
      ["Limit", formatLocal(r3)],
      ["プロファイル", "none"],
      ["PC", "my-mac"],
    ]);
  });

  it("draws the today budget and optional reserve in the tile and popup with level classes (#1932)", async () => {
    const s1 = Math.floor(Date.now() / 1000) + 2 * 3600;
    await start({
      ai_usage_all: usageAll(
        [
          account({
            accountUuid: "u1",
            profiles: ["intact"],
            usedPercent: 12,
            resetsAt: r1,
            session: { usedPercent: 30, resetsAt: s1 },
            dayBudget: { today: 12, todayLevel: "intact", reserve: null, reserveLevel: null },
          }),
          account({
            accountUuid: "u2",
            profiles: ["cutting"],
            usedPercent: 38,
            resetsAt: r2,
            session: null,
            dayBudget: { today: 8, todayLevel: "cutting", reserve: 16, reserveLevel: "low" },
          }),
          account({
            accountUuid: "u3",
            profiles: ["low"],
            usedPercent: 55,
            resetsAt: r3,
            session: null,
            dayBudget: { today: 2, todayLevel: "low", reserve: 5, reserveLevel: "low" },
          }),
          account({
            accountUuid: "u4",
            profiles: ["out"],
            usedPercent: 100,
            resetsAt: r3,
            session: null,
            dayBudget: { today: 0, todayLevel: "out", reserve: -4, reserveLevel: "out" },
          }),
          account({
            accountUuid: "u5",
            profiles: ["none"],
            usedPercent: 10,
            resetsAt: r3,
            session: null,
            dayBudget: null,
          }),
          account({
            accountUuid: "u6",
            profiles: ["zero"],
            usedPercent: 20,
            resetsAt: r3,
            session: null,
            dayBudget: { today: 0, todayLevel: "out", reserve: null, reserveLevel: null },
          }),
        ],
        { usedPercent: 46, resetsAt: r4, machines: ["Studio"] },
      ),
    });
    await waitForCount(".ai-tile", 7);
    expect((await lines()).map((t) => [t.key, t.stat, t.row])).toEqual([
      ["claude:u1", { label: "Today", labelClasses: ["ai-stat-label", "ai-stat-today"], pct: "12%", pctClasses: ["ai-pct", "ai-level-intact"] }, ["ai-icon", "ai-name", "ai-stat"]],
      ["claude:u2", { label: "Today", labelClasses: ["ai-stat-label", "ai-stat-today"], pct: "8%", pctClasses: ["ai-pct", "ai-level-cutting"] }, ["ai-icon", "ai-name", "ai-stat"]],
      ["claude:u3", { label: "Today", labelClasses: ["ai-stat-label", "ai-stat-today"], pct: "2%", pctClasses: ["ai-pct", "ai-level-low"] }, ["ai-icon", "ai-name", "ai-stat"]],
      ["claude:u4", { label: "Budget", labelClasses: ["ai-stat-label", "ai-stat-budget"], pct: "-4%", pctClasses: ["ai-pct", "ai-level-out"] }, ["ai-icon", "ai-name", "ai-stat"]],
      ["claude:u5", null, ["ai-icon", "ai-name"]],
      ["claude:u6", { label: "Today", labelClasses: ["ai-stat-label", "ai-stat-today"], pct: "0%", pctClasses: ["ai-pct", "ai-level-out"] }, ["ai-icon", "ai-name", "ai-stat"]],
      ["antigravity", null, ["ai-icon", "ai-name"]],
    ]);
    await openAccounts("claude:u1", "claude:u2", "claude:u3", "claude:u4", "claude:u5", "claude:u6");
    const tileSubs = (await lines()).map((t) => [t.key, t.subs.map((x) => ({ label: x.label, when: x.when, pct: x.pct, pctClasses: x.pctClasses }))]);
    expect(tileSubs).toEqual([
      [
        "claude:u1",
        [
          { label: "Week", when: formatLocal(r1), pct: "12%", pctClasses: ["ai-pct"] },
          { label: "5hour", when: formatLocalTime(s1), pct: "30%", pctClasses: ["ai-pct", "ai-level-cutting"] },
        ],
      ],
      [
        "claude:u2",
        [{ label: "Week", when: formatLocal(r2), pct: "38%", pctClasses: ["ai-pct"] }],
      ],
      [
        "claude:u3",
        [{ label: "Week", when: formatLocal(r3), pct: "55%", pctClasses: ["ai-pct"] }],
      ],
      [
        "claude:u4",
        [{ label: "Week", when: formatLocal(r3), pct: "100%", pctClasses: ["ai-pct", "hot"] }],
      ],
      ["claude:u5", [{ label: "Week", when: formatLocal(r3), pct: "10%", pctClasses: ["ai-pct"] }]],
      ["claude:u6", [{ label: "Week", when: formatLocal(r3), pct: "20%", pctClasses: ["ai-pct"] }]],
      ["antigravity", []],
    ]);

    const popupLevelVals = () =>
      browser.execute(() =>
        [...document.querySelectorAll<HTMLElement>("#account-popup .popup-kv-row")].flatMap((row) => {
          const b = row.querySelector<HTMLElement>(".popup-kv-val b");
          return b ? [[row.querySelector(".popup-kv-key")!.textContent, b.textContent, [...b.classList]]] : [];
        }),
      );

    await tileOf("claude:u1").click();
    expect(await popupRows()).toEqual([
      ["5hour", `30%${formatLocalTime(s1)} まで`],
      ["Today", "12%"],
      ["Week", "12%"],
      ["Limit", formatLocal(r1)],
      ["プロファイル", "intact"],
      ["PC", "my-mac"],
    ]);
    expect(await popupLevelVals()).toEqual([
      ["5hour", "30%", ["ai-level-cutting"]],
      ["Today", "12%", ["ai-level-intact"]],
      ["Week", "12%", []],
    ]);

    await tileOf("claude:u2").click();
    expect(await popupRows()).toEqual([
      ["Today", "8%"],
      ["Budget", "16%"],
      ["Week", "38%"],
      ["Limit", formatLocal(r2)],
      ["プロファイル", "cutting"],
      ["PC", "my-mac"],
    ]);
    expect(await popupLevelVals()).toEqual([
      ["Today", "8%", ["ai-level-cutting"]],
      ["Budget", "16%", ["ai-level-low"]],
      ["Week", "38%", []],
    ]);

    await tileOf("claude:u3").click();
    expect(await popupLevelVals()).toEqual([
      ["Today", "2%", ["ai-level-low"]],
      ["Budget", "5%", ["ai-level-low"]],
      ["Week", "55%", []],
    ]);

    await tileOf("claude:u4").click();
    expect(await popupRows()).toEqual([
      ["Today", "0%"],
      ["Budget", "-4%"],
      ["Week", "100%"],
      ["Limit", formatLocal(r3)],
      ["プロファイル", "out"],
      ["PC", "my-mac"],
    ]);
    expect(await popupLevelVals()).toEqual([
      ["Today", "0%", ["ai-level-out"]],
      ["Budget", "-4%", ["ai-level-out"]],
      ["Week", "100%", ["hot"]],
    ]);

    await tileOf("claude:u5").click();
    expect(await popupRows()).toEqual([
      ["Week", "10%"],
      ["Limit", formatLocal(r3)],
      ["プロファイル", "none"],
      ["PC", "my-mac"],
    ]);
  });

  const antigravity = (over: Partial<NonNullable<AiUsageAll["antigravity"]>> = {}): NonNullable<AiUsageAll["antigravity"]> => ({ usedPercent: 46, resetsAt: r4, machines: ["Studio"], ...over });

  it("draws the 5hour line of Antigravity under its Week and the 5hour row of its popup above Week when it has session", async () => {
    const s1 = Math.floor(Date.now() / 1000) + 2 * 3600;
    await start({ ai_usage_all: usageAll([], antigravity({ session: { usedPercent: 30, resetsAt: s1 } })) });
    await waitForCount(".ai-tile", 1);
    await openAccounts("antigravity");
    const [row] = await lines();
    expect(row.subs.map((x) => [x.label, x.when, x.pct])).toEqual([["Week", formatLocal(r4), "46%"], ["5hour", formatLocalTime(s1), "30%"]]);
    await tileOf("antigravity").click();
    expect(await popupRows()).toEqual([["5hour", `30%${formatLocalTime(s1)} まで`], ["Week", "46%"], ["Limit", formatLocal(r4)], ["PC", "Studio"]]);
  });

  it("draws the Today of Antigravity at the right end of its row and its Today and Budget rows above Week in the popup when it has dayBudget", async () => {
    await start({ ai_usage_all: usageAll([], antigravity({ dayBudget: { today: 8, todayLevel: "cutting", reserve: 16, reserveLevel: "low" } })) });
    await waitForCount(".ai-tile", 1);
    const [row] = await lines();
    expect([row.row, row.rowWhen, row.rowPct, row.stat]).toEqual([["ai-icon", "ai-name", "ai-stat"], null, null, { label: "Today", labelClasses: ["ai-stat-label", "ai-stat-today"], pct: "8%", pctClasses: ["ai-pct", "ai-level-cutting"] }]);
    await tileOf("antigravity").click();
    expect(await popupRows()).toEqual([["Today", "8%"], ["Budget", "16%"], ["Week", "46%"], ["Limit", formatLocal(r4)], ["PC", "Studio"]]);
  });

  it("draws the Budget of Antigravity at the right end of its row when its Today is 0", async () => {
    await start({ ai_usage_all: usageAll([], antigravity({ dayBudget: { today: 0, todayLevel: "out", reserve: -4, reserveLevel: "out" } })) });
    await waitForCount(".ai-tile", 1);
    const [row] = await lines();
    expect(row.stat).toEqual({ label: "Budget", labelClasses: ["ai-stat-label", "ai-stat-budget"], pct: "-4%", pctClasses: ["ai-pct", "ai-level-out"] });
  });

  it("opens and closes the lines of Antigravity with its own button, apart from its popup", async () => {
    await start({ ai_usage_all: usageAll([], antigravity()) });
    await waitForCount(".ai-tile", 1);
    const toggle = toggleOf("antigravity");
    await expect(toggle).toHaveAttribute("aria-label", "Antigravity の詳細");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect($(".ai-detail")).not.toExist();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect($(".ai-detail")).toBeDisplayed();
    await expect($("#account-popup")).not.toBeDisplayed();
    await tileOf("antigravity").click();
    await expect($("#account-popup")).toBeDisplayed();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect($(".ai-detail")).not.toExist();
    await expect($("#account-popup")).toBeDisplayed();
  });

  it("colours the row of Antigravity when only its 5hour is 80 and over", async () => {
    const s1 = Math.floor(Date.now() / 1000) + 2 * 3600;
    await start({ ai_usage_all: usageAll([], antigravity({ usedPercent: 10, session: { usedPercent: 80, resetsAt: s1 } })) });
    await waitForCount(".ai-tile", 1);
    expect((await lines()).map((t) => [t.key, t.hot])).toEqual([["antigravity", true]]);
    await openAccounts("antigravity");
    expect((await lines())[0].subs.map((x) => [x.label, x.pctClasses.includes("ai-level-out")])).toEqual([["Week", false], ["5hour", true]]);
  });

  it("opens the AI settings slide-over pane from the AI usage header gear, syncs the 2-handle slider and inputs, saves, and applies thresholds live", async () => {
    await start({
      ai_usage_all: usageAll([account({ accountUuid: "u1", usedPercent: 72 })], null),
    });
    await waitForCount(".ai-tile", 1);
    expect((await lines())[0].hot).toBe(false);
    await expect($("#ai-settings-pane")).not.toBeDisplayed();
    await $("#ai-usage-settings-btn").click();
    await expect($("#ai-settings-pane")).toBeDisplayed();
    await expect($("#ai-usage-settings-btn")).toHaveAttribute("aria-expanded", "true");
    await expect($("#ai-set-edge")).toHaveText("24%");

    // Keyboard adjustment on the left slider thumb updates dailyPercent (10 -> 11), edge (24 -> 18), and calls ai_usage_settings_set.
    const refreshMock = await mock("ai_usage_all", usageAll([account({ accountUuid: "u1", usedPercent: 72 })], null));
    await browser.execute(() => {
      document.getElementById("ai-alloc-thumb-left")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    await waitForCalls("ai_usage_settings_set", 1);
    await waitForCalls(refreshMock, 1);
    await expect($("#ai-set-edge")).toHaveText("18%");
    expect(await browser.execute(() => (document.getElementById("ai-set-daily") as HTMLInputElement).value)).toBe("11");

    // Lowering hotPercent to 70 marks the 72% account hot immediately.
    await browser.execute(() => {
      const input = document.getElementById("ai-set-hot") as HTMLInputElement;
      input.value = "70";
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await waitForCalls("ai_usage_settings_set", 2);
    expect((await lines())[0].hot).toBe(true);

    // Reset restores defaults.
    await $("#ai-usage-reset-defaults").click();
    await waitForCalls("ai_usage_settings_set", 3);
    await expect($("#ai-set-edge")).toHaveText("24%");
    expect((await lines())[0].hot).toBe(false);

    await $("#ai-settings-pane-close").click();
    await expect($("#ai-settings-pane")).not.toBeDisplayed();
    await expect($("#ai-usage-settings-btn")).toHaveAttribute("aria-expanded", "false");
  });

  const codex = (over: Partial<MergedCodexAccount> = {}): MergedCodexAccount => ({
    accountId: "c1",
    email: "codex@example.com",
    planType: "Plus",
    usedPercent: 34,
    resetsAt: r3,
    machines: ["Studio"],
    ...over,
  });

  it("draws Codex rows between Claude and Antigravity, falls back to Codex when email is empty, expands Week/5hour, shows Today/Budget pills, and marks >= 80% hot (#2649)", async () => {
    const s1 = Math.floor(Date.now() / 1000) + 2 * 3600;
    await start({
      ai_usage_all: usageAll(
        [account({ accountUuid: "u1", email: "claude@example.com", usedPercent: 20, resetsAt: r1 })],
        antigravity({ usedPercent: 15, resetsAt: r4 }),
        [
          codex({
            accountId: "c1",
            email: "codex@example.com",
            planType: "Plus",
            usedPercent: 34,
            resetsAt: r3,
            session: { usedPercent: 25, resetsAt: s1 },
            dayBudget: { today: 10, todayLevel: "intact", reserve: 16, reserveLevel: "low" },
          }),
          codex({
            accountId: "c2",
            email: "",
            planType: "",
            usedPercent: 82,
            resetsAt: r2,
            dayBudget: { today: 0, todayLevel: "out", reserve: 4, reserveLevel: "out" },
          }),
        ],
      ),
    });
    await waitForCount(".ai-tile", 4);
    expect(await drawn()).toEqual(["AI 使用量", "claude@example.com ●", "codex@example.com", "Codex", "Antigravity"]);
    expect((await lines()).map((t) => [t.key, t.hot, t.stat])).toEqual([
      ["claude:u1", false, null],
      ["codex:c1", false, { label: "Today", labelClasses: ["ai-stat-label", "ai-stat-today"], pct: "10%", pctClasses: ["ai-pct", "ai-level-intact"] }],
      ["codex:c2", true, { label: "Budget", labelClasses: ["ai-stat-label", "ai-stat-budget"], pct: "4%", pctClasses: ["ai-pct", "ai-level-out"] }],
      ["antigravity", false, null],
    ]);
    expect(await browser.execute(() => document.querySelectorAll('#ai-usage .ai-tile[data-kind="codex"] .ai-icon svg').length)).toBe(2);
    await expect(tileOf("codex:c1")).toHaveAttribute("aria-label", "Codex: codex@example.com");
    await expect(tileOf("codex:c2")).toHaveAttribute("aria-label", "Codex: Codex");

    await openAccounts("codex:c1", "codex:c2");
    const rows = await lines();
    expect(rows[1].subs.map((x) => [x.label, x.when, x.pct])).toEqual([
      ["Week", formatLocal(r3), "34%"],
      ["5hour", formatLocalTime(s1), "25%"],
    ]);
    expect(rows[2].subs.map((x) => [x.label, x.when, x.pct, x.pctClasses.includes("hot")])).toEqual([["Week", formatLocal(r2), "82%", true]]);
  });

  it("opens the popup of a Codex account with its plan and rows, and 設定を開く opens the AI usage tab (#2649)", async () => {
    const s1 = Math.floor(Date.now() / 1000) + 2 * 3600;
    await start({
      ai_usage_all: usageAll([], null, [
        codex({
          accountId: "c1",
          email: "codex@example.com",
          planType: "Pro",
          usedPercent: 45,
          resetsAt: r3,
          machines: ["Studio", "Laptop"],
          session: { usedPercent: 20, resetsAt: s1 },
          dayBudget: { today: 8, todayLevel: "cutting", reserve: 12, reserveLevel: "low" },
        }),
        codex({
          accountId: "c2",
          email: "",
          planType: "",
          usedPercent: 12,
          resetsAt: r2,
          machines: ["Studio"],
        }),
      ]),
    });
    await waitForCount(".ai-tile", 2);

    await tileOf("codex:c1").click();
    const popup = $("#account-popup");
    await expect(popup).toBeDisplayed();
    await expect(popup.$(".avatar.codex")).toExist();
    await expect(popup.$(".popup-email")).toHaveText("codex@example.com");
    await expect(popup.$(".popup-plan")).toHaveText("Codex ・ Pro プラン");
    await expect(popup.$(".status")).not.toExist();
    expect(await popupRows()).toEqual([
      ["5hour", `20%${formatLocalTime(s1)} まで`],
      ["Today", "8%"],
      ["Budget", "12%"],
      ["Week", "45%"],
      ["Limit", formatLocal(r3)],
      ["PC", "Studio、Laptop"],
    ]);

    await tileOf("codex:c2").click();
    await expect(popup.$(".popup-email")).toHaveText("Codex");
    await expect(popup.$(".popup-plan")).toHaveText("Codex");
    expect(await popupRows()).toEqual([
      ["Week", "12%"],
      ["Limit", formatLocal(r2)],
      ["PC", "Studio"],
    ]);

    await popup.$("button=設定を開く").click();
    await expect($("#ai-settings-pane")).toBeDisplayed();
    await expect($("#ai-settings-tab-usage")).toHaveAttribute("aria-selected", "true");
    await expect($("#ai-settings-panel-usage")).toBeDisplayed();
    await expect(popup).not.toBeDisplayed();
  });

  const rightClickTile = (key: string) =>
    browser.execute(
      (id, k) => {
        if (!window.__e2e_once__(id)) return;
        const el = document.querySelector<HTMLElement>(`.ai-tile[data-key="${k}"]`)!;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + 20, clientY: r.top + r.height / 2 }));
      },
      onceId(),
      key,
    );

  it("renames accounts via right-click menu inline edit (Enter save, Escape cancel, empty reset) and shows 元の名前に戻す only when renamed (#2624)", async () => {
    await start({
      ai_usage_all: usageAll(
        [account({ accountUuid: "u1", email: "Claude@Example.com", usedPercent: 42, resetsAt: r1 })],
        antigravity({ usedPercent: 30, resetsAt: r4 }),
        [codex({ accountId: "c1", email: "codex@example.com", usedPercent: 25, resetsAt: r3 })],
      ),
    });
    await waitForCount(".ai-tile", 3);

    // Before rename: menu has only 名前を変更.
    await rightClickTile("claude:u1");
    await expect($(".menu")).toBeDisplayed();
    expect(await textsOf('.menu [role="menuitem"]')).toEqual(["名前を変更"]);
    await $('.menu button[role="menuitem"]:nth-child(1)').click();
    await expect($(".ai-rename-input")).toBeDisplayed();

    // Escape cancels without calling ai_usage_account_name_set.
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>(".ai-rename-input")!;
      input.value = "一時的な名前";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await expect($(".ai-rename-input")).not.toExist();
    await expect(tileOf("claude:u1").$(".ai-name-text")).toHaveText("Claude@Example.com");
    expect(await callsOf("ai_usage_account_name_set")).toEqual([]);

    // Enter saves the custom name and updates tile text, aria-label, and toggle aria-label.
    await rightClickTile("claude:u1");
    await $('.menu button[role="menuitem"]:nth-child(1)').click();
    await expect($(".ai-rename-input")).toBeDisplayed();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>(".ai-rename-input")!;
      input.value = "会社 Claude";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitForCalls("ai_usage_account_name_set", 1);
    await expect(tileOf("claude:u1").$(".ai-name-text")).toHaveText("会社 Claude");
    await expect(tileOf("claude:u1")).toHaveAttribute("aria-label", "Claude: 会社 Claude（ログイン中）");
    await expect(toggleOf("claude:u1")).toHaveAttribute("aria-label", "会社 Claude の詳細");

    // Once renamed, menu also shows 元の名前に戻す.
    await rightClickTile("claude:u1");
    await expect($(".menu")).toBeDisplayed();
    expect(await textsOf('.menu [role="menuitem"]')).toEqual(["名前を変更", "元の名前に戻す"]);
    await $('.menu button[role="menuitem"]:nth-child(2)').click();
    await waitForCalls("ai_usage_account_name_set", 2);
    await expect(tileOf("claude:u1").$(".ai-name-text")).toHaveText("Claude@Example.com");
    await expect(tileOf("claude:u1")).toHaveAttribute("aria-label", "Claude: Claude@Example.com（ログイン中）");

    // Rename Antigravity, then clear to empty via inline edit to reset to default.
    await rightClickTile("antigravity");
    await $('.menu button[role="menuitem"]:nth-child(1)').click();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>(".ai-rename-input")!;
      input.value = "AGY 仕事用";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitForCalls("ai_usage_account_name_set", 3);
    await expect(tileOf("antigravity").$(".ai-name-text")).toHaveText("AGY 仕事用");
    await expect(tileOf("antigravity")).toHaveAttribute("aria-label", "Antigravity: AGY 仕事用");

    await rightClickTile("antigravity");
    await $('.menu button[role="menuitem"]:nth-child(1)').click();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>(".ai-rename-input")!;
      input.value = "   ";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitForCalls("ai_usage_account_name_set", 4);
    await expect(tileOf("antigravity").$(".ai-name-text")).toHaveText("Antigravity");
  });

  it("edits display names inside #account-popup, shows original email as .popup-sub-email, cancels only edit on Escape, and resets on empty (#2624)", async () => {
    await start({
      ai_usage_all: usageAll(
        [account({ accountUuid: "u1", email: "Claude@Example.com", usedPercent: 42, resetsAt: r1 })],
        antigravity({ usedPercent: 30, resetsAt: r4 }),
        [codex({ accountId: "c1", email: "codex@example.com", usedPercent: 25, resetsAt: r3 })],
      ),
    });
    await waitForCount(".ai-tile", 3);

    const popup = $("#account-popup");
    await tileOf("codex:c1").click();
    await expect(popup).toBeDisplayed();
    await expect(popup.$(".popup-email")).toHaveText("codex@example.com");
    await expect(popup.$(".popup-sub-email")).not.toExist();

    // Open edit form, press Escape -> cancels edit only, popup stays open.
    await popup.$(".popup-edit-btn").click();
    await expect(popup.$(".popup-edit-form")).toBeDisplayed();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>("#account-popup .popup-edit-form .ai-rename-input")!;
      input.value = "途中入力";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await expect(popup).toBeDisplayed();
    await expect(popup.$(".popup-edit-form")).not.toExist();
    await expect(popup.$(".popup-email")).toHaveText("codex@example.com");

    // Save custom name from popup -> shows custom name + original email in .popup-sub-email.
    await popup.$(".popup-edit-btn").click();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>("#account-popup .popup-edit-form .ai-rename-input")!;
      input.value = "個人 Codex";
    });
    await popup.$('.popup-edit-form button[type="submit"]').click();
    await waitForCalls("ai_usage_account_name_set", 1);
    await expect(popup.$(".popup-email")).toHaveText("個人 Codex");
    await expect(popup.$(".popup-sub-email")).toHaveText("codex@example.com");
    await expect(tileOf("codex:c1").$(".ai-name-text")).toHaveText("個人 Codex");

    // Empty save resets back to default email and removes .popup-sub-email.
    await popup.$(".popup-edit-btn").click();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>("#account-popup .popup-edit-form .ai-rename-input")!;
      input.value = "";
    });
    await popup.$('.popup-edit-form button[type="submit"]').click();
    await waitForCalls("ai_usage_account_name_set", 2);
    await expect(popup.$(".popup-email")).toHaveText("codex@example.com");
    await expect(popup.$(".popup-sub-email")).not.toExist();

    // Antigravity has no email, so renaming it never renders .popup-sub-email.
    await tileOf("antigravity").click();
    await popup.$(".popup-edit-btn").click();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>("#account-popup .popup-edit-form .ai-rename-input")!;
      input.value = "AGY メイン";
    });
    await popup.$('.popup-edit-form button[type="submit"]').click();
    await waitForCalls("ai_usage_account_name_set", 3);
    await expect(popup.$(".popup-email")).toHaveText("AGY メイン");
    await expect(popup.$(".popup-sub-email")).not.toExist();
  });

  it("preserves inline and popup rename inputs across periodic ai_usage_all refreshes (#2624)", async () => {
    const initial = usageAll([account({ accountUuid: "u1", email: "Claude@Example.com", usedPercent: 42, resetsAt: r1 })], null);
    await start({ ai_usage_all: initial, machine_resources: [], ...timers({ aiUsage: 200, machineResources: 600_000 }) });
    await waitForCount(".ai-tile", 1);

    // Inline rename stays intact when ai_usage_all returns updated usage.
    await rightClickTile("claude:u1");
    await $('.menu button[role="menuitem"]:nth-child(1)').click();
    await expect($(".ai-rename-input")).toBeDisplayed();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>(".ai-rename-input")!;
      input.dataset.same = "inline";
      input.value = "入力中の名前";
    });
    const updated1 = usageAll([account({ accountUuid: "u1", email: "Claude@Example.com", usedPercent: 88, resetsAt: r1 })], null);
    const poll1 = await mock("ai_usage_all", updated1);
    await waitForCalls(poll1, 2);
    expect(
      await browser.execute(() => {
        const input = document.querySelector<HTMLInputElement>(".ai-rename-input");
        return { same: input?.dataset.same ?? null, value: input?.value ?? null };
      }),
    ).toEqual({ same: "inline", value: "入力中の名前" });
    await browser.execute(() => {
      document.querySelector<HTMLInputElement>(".ai-rename-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    // After cancel, latest usage (88% -> hot) is drawn.
    expect((await lines())[0].hot).toBe(true);

    // Popup edit form stays intact when ai_usage_all returns updated usage.
    await tileOf("claude:u1").click();
    await $("#account-popup .popup-edit-btn").click();
    await expect($("#account-popup .popup-edit-form")).toBeDisplayed();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>("#account-popup .popup-edit-form .ai-rename-input")!;
      input.dataset.same = "popup";
      input.value = "ポップアップ入力中";
    });
    const updated2 = usageAll([account({ accountUuid: "u1", email: "Claude@Example.com", usedPercent: 55, resetsAt: r1 })], null);
    const poll2 = await mock("ai_usage_all", updated2);
    await waitForCalls(poll2, 2);
    expect(
      await browser.execute(() => {
        const input = document.querySelector<HTMLInputElement>("#account-popup .popup-edit-form .ai-rename-input");
        return { same: input?.dataset.same ?? null, value: input?.value ?? null };
      }),
    ).toEqual({ same: "popup", value: "ポップアップ入力中" });
    await $('#account-popup .popup-edit-form button[type="button"]').click();
    expect(await popupRows()).toEqual([["Week", "55%"], ["Limit", formatLocal(r1)], ["プロファイル", "work"], ["PC", "my-mac"]]);
  });

  it("rolls back the display name and shows an error card when ai_usage_account_name_set fails (#2624)", async () => {
    await start({
      ai_usage_all: usageAll([account({ accountUuid: "u1", email: "Claude@Example.com", usedPercent: 42, resetsAt: r1 })], null),
    });
    await waitForCount(".ai-tile", 1);
    await mock("ai_usage_account_name_set", rejects("設定ファイルを保存できません"));

    await rightClickTile("claude:u1");
    await $('.menu button[role="menuitem"]:nth-child(1)').click();
    await browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>(".ai-rename-input")!;
      input.value = "保存失敗テスト";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await expect($(CARD)).toBeDisplayed();
    await expect($(CARD)).toHaveText("設定ファイルを保存できません");
    await expect(tileOf("claude:u1").$(".ai-name-text")).toHaveText("Claude@Example.com");
  });

  const accountKeys = () =>
    browser.execute(() => [...document.querySelectorAll<HTMLElement>("#ai-usage > .ai-account")].map((e) => e.dataset.account));

  const dragAccount = (from: string, to: string, place: "before" | "after", release = true, clickAfter = false) =>
    browser.execute(
      (a, b, p, up, doClick, once) => {
        if (!window.__e2e_once__(once)) return;
        const rowOf = (k: string) => document.querySelector<HTMLElement>(`#ai-usage > .ai-account[data-account="${k}"]`)!;
        const tile = rowOf(a).querySelector<HTMLElement>(".ai-tile")!;
        const g = tile.getBoundingClientRect();
        const x = g.left + g.width / 2;
        const init = (y: number, buttons: number) => ({ bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 9, isPrimary: true });
        tile.dispatchEvent(new PointerEvent("pointerdown", init(g.top + g.height / 2, 1)));
        const t = rowOf(b).getBoundingClientRect();
        const y = p === "before" ? t.top + 2 : t.bottom - 2;
        document.dispatchEvent(new PointerEvent("pointermove", init(y, 1)));
        if (up) {
          document.dispatchEvent(new PointerEvent("pointerup", init(y, 0)));
          if (doClick) tile.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        }
      },
      from,
      to,
      place,
      release,
      clickAfter,
      onceId(),
    );

  it("displays AI usage accounts in saved accountOrder, appends unlisted accounts in default order, and ignores missing keys (#2650)", async () => {
    await start({
      ai_usage_settings: {
        dailyPercent: 10,
        reservePercent: 16,
        todayLowPercent: 30,
        reserveOutPercent: 5,
        hotPercent: 80,
        sessionStepPercent: 10,
        fetchIntervalSecs: 180,
        accountNames: {},
        accountOrder: ["antigravity", "claude:missing", "codex:c1"],
      },
      ai_usage_all: usageAll(
        [account({ accountUuid: "u1", email: "claude1@example.com", resetsAt: r1 }), account({ accountUuid: "u2", email: "claude2@example.com", resetsAt: r2 })],
        antigravity({ resetsAt: r4 }),
        [codex({ accountId: "c1", email: "codex1@example.com", resetsAt: r3 }), codex({ accountId: "c2", email: "codex2@example.com", resetsAt: r3 })],
      ),
    });
    await waitForCount(".ai-tile", 5);
    await browser.waitUntil(async () => (await accountKeys()).join() === "antigravity,codex:c1,claude:u1,claude:u2,codex:c2");
    expect(await accountKeys()).toEqual(["antigravity", "codex:c1", "claude:u1", "claude:u2", "codex:c2"]);
  });

  it("reorders AI usage accounts by pointer drag, saves via ai_usage_account_order_set while keeping hidden keys, and suppresses popup on drag click (#2650)", async () => {
    await start({
      ai_usage_settings: {
        dailyPercent: 10,
        reservePercent: 16,
        todayLowPercent: 30,
        reserveOutPercent: 5,
        hotPercent: 80,
        sessionStepPercent: 10,
        fetchIntervalSecs: 180,
        accountNames: {},
        accountOrder: ["codex:c1", "claude:offline", "claude:u1", "antigravity"],
      },
      ai_usage_all: usageAll(
        [account({ accountUuid: "u1", email: "claude@example.com", resetsAt: r1 })],
        antigravity({ resetsAt: r4 }),
        [codex({ accountId: "c1", email: "codex@example.com", resetsAt: r3 })],
      ),
    });
    await waitForCount(".ai-tile", 3);
    await browser.waitUntil(async () => (await accountKeys()).join() === "codex:c1,claude:u1,antigravity");

    const setOrder = await mock("ai_usage_account_order_set", ["antigravity", "codex:c1", "claude:u1", "claude:offline"]);
    await dragAccount("antigravity", "codex:c1", "before", true, true);
    expect(await waitForCalls(setOrder)).toEqual([{ order: ["antigravity", "codex:c1", "claude:u1", "claude:offline"] }]);
    await browser.waitUntil(async () => (await accountKeys()).join() === "antigravity,codex:c1,claude:u1");
    await expect($("#account-popup")).not.toBeDisplayed();

    // A normal click still opens the popup after drag ends.
    await tileOf("antigravity").click();
    await expect($("#account-popup")).toBeDisplayed();
  });

  it("cancels AI usage account drag on Escape and saves nothing for a same-position drop (#2650)", async () => {
    await start({
      ai_usage_all: usageAll(
        [account({ accountUuid: "u1", email: "claude@example.com", resetsAt: r1 })],
        antigravity({ resetsAt: r4 }),
        [codex({ accountId: "c1", email: "codex@example.com", resetsAt: r3 })],
      ),
    });
    await waitForCount(".ai-tile", 3);
    const setOrder = await mock("ai_usage_account_order_set", ["claude:u1", "codex:c1", "antigravity"]);

    await dragAccount("codex:c1", "codex:c1", "before", true);
    await dragAccount("antigravity", "claude:u1", "before", false);
    await browser.waitUntil(async () => (await accountKeys())[0] === "antigravity");
    await browser.execute((once) => window.__e2e_once__(once) && document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })), onceId());
    await browser.waitUntil(async () => (await accountKeys()).join() === "claude:u1,codex:c1,antigravity");
    await browser.execute((once) => window.__e2e_once__(once) && document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 9 })), onceId());
    expect(await callsOf(setOrder)).toEqual([]);
    expect(await accountKeys()).toEqual(["claude:u1", "codex:c1", "antigravity"]);
  });

  it("rolls back account order and shows an error card when ai_usage_account_order_set fails (#2650)", async () => {
    await start({
      ai_usage_all: usageAll(
        [account({ accountUuid: "u1", email: "claude@example.com", resetsAt: r1 })],
        antigravity({ resetsAt: r4 }),
        [codex({ accountId: "c1", email: "codex@example.com", resetsAt: r3 })],
      ),
    });
    await waitForCount(".ai-tile", 3);
    const setOrder = await mock("ai_usage_account_order_set", rejects("並び順を保存できません"));

    await dragAccount("antigravity", "claude:u1", "before", true);
    await waitForCalls(setOrder);
    await expect($(CARD)).toBeDisplayed();
    await expect($(CARD)).toHaveText("並び順を保存できません");
    await browser.waitUntil(async () => (await accountKeys()).join() === "claude:u1,codex:c1,antigravity");
  });
});
