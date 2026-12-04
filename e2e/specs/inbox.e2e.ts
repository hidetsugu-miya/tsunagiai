import { account, boot, callsOf, holds, icloudAccount, icloudInbox, inbox, isoDate, mock, onceId, pressUndo, rejects, release, rowOf, setClock, textsOf, thread, threadDetail, waitForCalls, waitForCount, CARD, CARDS, WARN_CARDS, count, logged, waitForCard, waitForLog } from "../support";

// Fires the event the app's sync round listens for (the window is shown again), which runs one round at once.
const syncRound = () =>
  browser.execute((id) => {
    if (!window.__e2e_once__(id)) return;
    document.dispatchEvent(new Event("visibilitychange"));
  }, onceId());

// Makes the list load again (the reload button shows only after a failed load): a sync that says the account needs a login does that. Returns once that round has run.
async function loadByNeedsLogin() {
  const sync = await mock("sync", { kind: "needsLogin" });
  await syncRound();
  await waitForCalls(sync);
  await mock("sync", { kind: "unchanged" });
}

// Sets the page's clock `ms` after the real time now.
const clockAfter = (ms: number) => {
  const d = new Date(Date.now() + ms);
  return setClock(`${isoDate(d)}T${d.toTimeString().slice(0, 8)}`);
};

describe("inbox", () => {
  beforeEach(async () => {
    await boot({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  it("lists the unread threads under the 未読 heading with their count, then the read ones under the 既読 heading", async () => {
    await expect($("#unread-heading span:not(#unread-count)")).toHaveText("未読");
    await expect($("#unread-count")).toHaveText("2");
    await expect($("#read-heading")).toHaveText("既読");
    await expect($("#unread-threads")).toHaveText(expect.stringContaining("First unread"));
    await expect($("#unread-threads")).toHaveText(expect.stringContaining("Second unread"));
    await waitForCount("#read-threads li", 1);
    await expect($("#read-threads")).toHaveText(expect.stringContaining("Already read"));
  });

  it("reads none of the libraries that only the Orca screens use while the list is shown (#414)", async () => {
    const found = await browser.execute("return [typeof Terminal, typeof FitAddon, typeof Unicode11Addon, typeof WebLinksAddon, typeof hljs, typeof TsunagiaiCodeMirror, document.querySelectorAll('script[src*=\"vendor/xterm\"], script[src*=\"vendor/addon-\"], script[src*=\"vendor/highlight\"], script[src*=\"vendor/codemirror\"]').length]");
    expect(found).toEqual(["undefined", "undefined", "undefined", "undefined", "undefined", "undefined", 0]);
  });

  it("makes the header of the list a place to drag the window by", async () => {
    await expect($("#inbox-header")).toBeDisplayed();
    await expect($("#inbox-header")).toHaveAttribute("data-tauri-drag-region", "deep");
  });

  it("archives a row through the archive command", async () => {
    const archive = await mock("archive", true);
    const row = rowOf("unread-threads", "First unread");
    await row.moveTo();
    await row.$(".archive-row").click();
    await waitForCount("#unread-threads li", 1);
    await waitForCalls(archive);
    expect(await callsOf(archive)).toEqual([{ account, id: "t1" }]);
    await expect($(".toast")).toHaveText(expect.stringContaining("アーカイブしました"));
  });

  it("brings the archived row back with Cmd+Z through unarchive", async () => {
    await mock("archive", true);
    const unarchive = await mock("unarchive", true);
    const row = rowOf("unread-threads", "First unread");
    await row.moveTo();
    await row.$(".archive-row").click();
    await waitForCount("#unread-threads li", 1);
    // The undo is armed once archive has answered, which is when the notice shows.
    await expect($(".toast")).toHaveText(expect.stringContaining("元に戻す"));
    await pressUndo();
    await waitForCalls(unarchive);
    expect(await callsOf(unarchive)).toContainEqual({ account, id: "t1" });
    await waitForCount("#unread-threads li", 2);
  });

  it("trashes a row through the trash command", async () => {
    const trash = await mock("trash", true);
    const row = rowOf("unread-threads", "Second unread");
    await row.moveTo();
    await row.$(".trash-row").click();
    await waitForCount("#unread-threads li", 1);
    await waitForCalls(trash);
    expect(await callsOf(trash)).toContainEqual({ account, id: "t2" });
    await expect($(".toast")).toHaveText(expect.stringContaining("ゴミ箱へ移動しました"));
  });

  it("shows a spinner in place of the Todo button's icon while the task is made, even after the mouse leaves the row", async () => {
    const make = await mock("todoist_task_from_mail", holds);
    const row = rowOf("unread-threads", "First unread");
    await row.moveTo();
    await row.$(".todo-row").click();
    expect(await waitForCalls(make)).toEqual([{ account, threadId: "t1", subject: "First unread" }]);
    await expect(row.$(".todo-row .spin")).toExist();
    await expect(row.$(".todo-row svg")).not.toExist();
    await expect(row.$(".todo-row")).toBeDisabled();
    // The click leaves the focus on the button, which would keep the row's buttons shown by itself.
    await browser.execute(() => (document.activeElement as HTMLElement).blur());
    await $("#read-heading").moveTo();
    await expect(row.$(".todo-row .spin")).toBeDisplayed();
    await release(make, true);
    await expect(row.$(".todo-row .spin")).not.toExist();
    await expect(row.$(".todo-row svg")).toExist();
    await expect(row.$(".todo-row")).toBeEnabled();
    await expect($(".toast")).toHaveText(expect.stringContaining("First unread"));
  });

  it("keeps the spinner and the disabled Todo button on a row rebuilt by a reload while the task is made, and puts them back after", async () => {
    const make = await mock("todoist_task_from_mail", holds);
    const row = rowOf("unread-threads", "First unread");
    await row.moveTo();
    await row.$(".todo-row").click();
    await waitForCalls(make);
    // Marks the rows on screen, so the rebuilt ones can be told apart.
    await browser.execute(() => {
      for (const li of document.querySelectorAll("#unread-threads li")) li.setAttribute("data-old", "");
    });
    // Nothing failed, so there is no reload button: the sync round loads the list again and rebuilds the rows.
    await loadByNeedsLogin();
    await waitForCount("#unread-threads li:not([data-old])", 2);
    await expect(rowOf("unread-threads", "First unread").$(".todo-row .spin")).toExist();
    await expect(rowOf("unread-threads", "First unread").$(".todo-row")).toBeDisabled();
    // Only that thread: the other row's button is a normal one.
    await expect(rowOf("unread-threads", "Second unread").$(".todo-row .spin")).not.toExist();
    await release(make, true);
    await expect(rowOf("unread-threads", "First unread").$(".todo-row .spin")).not.toExist();
    await expect(rowOf("unread-threads", "First unread").$(".todo-row svg")).toExist();
    await expect(rowOf("unread-threads", "First unread").$(".todo-row")).toBeEnabled();
    expect(await callsOf(make)).toHaveLength(1);
  });

  it("shows a header with the title only on the list, with the unread operation at the right end of the 未読 heading, no reload button while nothing failed, and keeps the list header while a thread tab is open", async () => {
    await expect($("#title")).not.toExist();
    await expect($("#reload")).not.toExist();
    await expect($("#inbox-state button")).not.toExist();
    await expect($("#inbox-header")).toBeDisplayed();
    await expect($("#inbox-header h1")).toHaveText("受信トレイ");
    await expect($("#inbox-header #mail-mark-all")).not.toExist();
    await expect($("#unread-heading #mail-mark-all")).toHaveText("すべて既読にする");
    expect(await browser.execute(() => document.getElementById("unread-heading")!.lastElementChild!.id)).toBe("mail-mark-all");
    await expect($("#mail-header")).not.toExist();
    await mock("thread", threadDetail("Already read", "Old news", false));
    await rowOf("read-threads", "Already read").$(".subject").click();
    await expect($("#mail-tabbar")).toBeDisplayed();
    await expect($("#inbox-header")).toBeDisplayed();
    await expect($("#thread-label")).toHaveText("受信トレイ");
    await $("#mail-tabs .orca-tab-close").click();
    await expect($("#mail-tabbar")).not.toBeDisplayed();
    await expect($("#inbox-header")).toBeDisplayed();
  });

  it("fixes the header above the list: it stays where it is while the list scrolls", async () => {
    const many = Array.from({ length: 30 }, (_, i) => thread(`m${i}`, `Thread ${i}`, true));
    await boot({ inbox: inbox(many) });
    await waitForCount("#unread-threads li", 30);
    const top = () => browser.execute(() => document.getElementById("inbox-header")!.getBoundingClientRect().top);
    const before = await top();
    await browser.execute(() => {
      document.getElementById("main")!.scrollTop = 400;
    });
    expect(await browser.execute(() => document.getElementById("main")!.scrollTop)).toBeGreaterThan(0);
    expect(await top()).toBe(before);
    expect(await browser.execute(() => document.getElementById("main")!.contains(document.getElementById("inbox-header")))).toBe(false);
  });

  describe("marking all read", () => {
    const unreadThreads = (n: number) => Array.from({ length: n }, (_, i) => thread(`m${i}`, `Thread ${i}`, true));

    it("is not shown, with its 未読 heading, when no thread is unread, and can be pressed with one", async () => {
      await boot({ inbox: inbox([thread("t3", "Already read", false)]) });
      await waitForCount("#read-threads li", 1);
      await expect($("#unread-heading")).not.toBeDisplayed();
      await expect($("#mail-mark-all")).not.toBeDisplayed();
      await boot({ inbox: inbox() });
      await waitForCount("#unread-threads li", 2);
      await expect($("#unread-heading")).toBeDisplayed();
      await expect($("#mail-mark-all")).toBeEnabled();
    });

    it("makes every unread thread read with set_read, one request each, changes the rows at once, and offers 元に戻す", async () => {
      const setRead = await mock("set_read", holds);
      await $("#mail-mark-all").click();
      // Before Gmail has answered, both rows are read and in the read section, and the 未読 heading with the button has nothing left to show.
      await waitForCount("#unread-threads li", 0);
      await waitForCount("#read-threads li", 3);
      await expect($("#unread-heading")).not.toBeDisplayed();
      expect(await waitForCalls(setRead, 2)).toEqual([
        { account, id: "t1", read: true },
        { account, id: "t2", read: true },
      ]);
      await release(setRead, true);
      await release(setRead, true);
      await expect($(".toast")).toHaveText(expect.stringContaining("2 件を既読にしました"));
      await expect($(".toast button")).toHaveText("元に戻す");
      expect(await browser.execute(() => document.querySelectorAll("#read-threads li:not(.unread)").length)).toBe(3);
    });

    it("sends at most 4 requests at once", async () => {
      await boot({ inbox: inbox(unreadThreads(6)) });
      await waitForCount("#unread-threads li", 6);
      const setRead = await mock("set_read", holds);
      await $("#mail-mark-all").click();
      await waitForCalls(setRead, 4);
      await browser.pause(300);
      expect(await callsOf(setRead)).toHaveLength(4);
      await release(setRead, true);
      await waitForCalls(setRead, 5);
      await browser.pause(300);
      expect(await callsOf(setRead)).toHaveLength(5);
      await release(setRead, true);
      await waitForCalls(setRead, 6);
      for (let i = 0; i < 4; i++) await release(setRead, true);
      await expect($(".toast")).toHaveText(expect.stringContaining("6 件を既読にしました"));
    });

    it("puts a thread whose request failed back as unread, says so, and offers 元に戻す for the others", async () => {
      const setRead = await mock("set_read", holds);
      await $("#mail-mark-all").click();
      await waitForCalls(setRead, 2);
      await release(setRead, rejects("Gmail が断りました"));
      await release(setRead, true);
      // The failures are reported once, when the last request has answered; the row that failed is unread again, so the 未読 heading is back with its count.
      await expect($(CARD)).toHaveText(expect.stringContaining("1 件を更新できませんでした: Gmail が断りました"));
      await waitForCount("#unread-threads li", 1);
      await expect($("#unread-count")).toHaveText("1");
      await expect(rowOf("unread-threads", "First unread")).toExist();
      await expect($(".toast")).toHaveText(expect.stringContaining("1 件を既読にしました"));
      await expect($("#mail-mark-all")).toBeEnabled();
    });

    it("makes the threads it changed unread again with 元に戻す, with set_read, and says so", async () => {
      const setRead = await mock("set_read", true);
      await $("#mail-mark-all").click();
      await waitForCalls(setRead, 2);
      await expect($(".toast button")).toHaveText("元に戻す");
      await $(".toast button").click();
      await waitForCount("#unread-threads li", 2);
      expect((await callsOf(setRead)).slice(2)).toEqual([
        { account, id: "t1", read: false },
        { account, id: "t2", read: false },
      ]);
      await expect($(".toast")).toHaveText(expect.stringContaining("元に戻しました"));
    });

    it("reads the list again for a login that is needed, and the card of another failure stays", async () => {
      const setRead = await mock("set_read", holds);
      await $("#mail-mark-all").click();
      await waitForCalls(setRead, 2);
      await release(setRead, rejects("Gmail が断りました"));
      await release(setRead, null);
      await expect($(CARD)).toHaveText(expect.stringContaining("Gmail が断りました"));
      // The list was read again (the startup read and this one), and it did not hide the error.
      await waitForCalls("inbox", 2);
      await browser.pause(300);
      await expect($(CARD)).toHaveText(expect.stringContaining("Gmail が断りました"));
    });

    it("keeps a row as it is when a sync arrives while its request is on its way", async () => {
      const setRead = await mock("set_read", holds);
      await $("#mail-mark-all").click();
      await waitForCalls(setRead, 2);
      // Gmail still says the thread is unread: the row keeps the state the user chose.
      await mock("sync", { kind: "changed", threads: [thread("t1", "First unread", true)], removed: [], historyId: "101" });
      await syncRound();
      await waitForCalls("sync");
      await browser.pause(300);
      await waitForCount("#unread-threads li", 0);
      await release(setRead, true);
      await release(setRead, true);
    });
  });

  it("loads again at the next sync round when a sync needs a login while a thread is open, and keeps the thread", async () => {
    await mock("thread", threadDetail("Already read", "Old news", false));
    await rowOf("read-threads", "Already read").$(".subject").click();
    await expect($("#thread")).toBeDisplayed();
    const sync = await mock("sync", { kind: "needsLogin" });
    await mock("inbox", { ...inbox(), needsLogin: [account] });
    await syncRound();
    await waitForCalls(sync);
    // The list stays visible beside the open thread tab (M-14), so inbox reloads at once while keeping the open thread.
    expect(await waitForCalls("inbox")).toHaveLength(1);
    await expect($("#thread")).toBeDisplayed();
    await waitForCard("再ログインが必要です");
    expect(await count(WARN_CARDS)).toBe(1);
  });

  // The text of the failure card of the list (M-1, A-28), "" when no card is drawn.
  const failureText = async () => (await textsOf(CARD)).join(" ");

  describe("a retry of a load that failed, in the background", () => {
    // Runs the due retry with `answer`, and returns once its load has ended.
    async function retry(answer: unknown, afterMs: number) {
      await mock("inbox", answer);
      await clockAfter(afterMs);
      await syncRound();
      await waitForCalls("inbox");
      await browser.pause(300);
    }

    it("keeps the thread that is open when it fails again", async () => {
      await mock("thread", threadDetail("Already read", "Old news", false));
      await rowOf("read-threads", "Already read").$(".subject").click();
      await expect($("#thread")).toBeDisplayed();
      await mock("sync", { kind: "needsLogin" });
      await mock("inbox", rejects("boom"));
      await syncRound();
      await waitForCalls("sync");
      await mock("sync", { kind: "unchanged" });
      await syncRound();
      await waitForCalls("inbox");
      await browser.pause(300);
      await expect($("#thread")).toBeDisplayed();
      expect(await failureText()).toContain("boom");
      await retry(rejects("boom"), 70_000);
      await expect($("#thread")).toBeDisplayed();
      expect(await callsOf("inbox")).toHaveLength(1);
      expect(await failureText()).toContain("boom");
    });

    it("keeps the focus on the same button of the same row when the rows are drawn again", async () => {
      const failing = { ...inbox(), failed: { [account]: "quota" } };
      await mock("inbox", failing);
      await loadByNeedsLogin();
      await browser.pause(300);
      await browser.execute(() => {
        for (const li of document.querySelectorAll<HTMLElement>("#unread-threads li")) li.setAttribute("data-old", "");
        const li = [...document.querySelectorAll<HTMLElement>("#unread-threads li")].find((e) => e.textContent?.includes("Second unread"))!;
        li.querySelector<HTMLElement>(".read-box")!.focus();
      });
      await expect(rowOf("unread-threads", "Second unread").$(".read-box")).toBeFocused();
      await retry(failing, 70_000);
      await waitForCount("#unread-threads li:not([data-old])", 2);
      await expect(rowOf("unread-threads", "Second unread").$(".read-box")).toBeFocused();
    });

    it("keeps one card for the failure while another screen is shown, rewrites it in place and writes the log once for a text", async () => {
      const failing = { ...inbox(), failed: { [account]: "quota" } };
      await mock("inbox", failing);
      await loadByNeedsLogin();
      await waitForCard("quota");
      expect(await count(CARDS)).toBe(1);
      await $("#nav-settings").click();
      // It fails with another text: the card is rewritten, not drawn again, and the log gets a line.
      await retry(rejects("boom"), 70_000);
      expect(await count(CARDS)).toBe(1);
      expect(await failureText()).toContain("boom");
      await waitForLog("boom");
      // The same text again: no new card and no new line.
      await retry(rejects("boom"), 200_000);
      expect(await count(CARDS)).toBe(1);
      expect((await logged()).filter((l) => l.message.includes("boom"))).toHaveLength(1);
      // It works: the card goes.
      await retry(inbox(), 500_000);
      expect(await count(CARDS)).toBe(0);
    });

    it("clears the failure of the last load when it works", async () => {
      await mock("inbox", rejects("boom"));
      await loadByNeedsLogin();
      await waitForCard("boom");
      await retry(inbox(), 70_000);
      expect(await count(CARDS)).toBe(0);
    });
  });

  describe("an iCloud account (M-13)", () => {
    const icloud = "me@icloud.com";
    // The ID of an iCloud thread is the hexadecimal form of the Message-ID of its root mail.
    const lunch = { ...thread("6c756e6368406578616d706c65", "Lunch on Friday", true), account: icloud };

    it("lists the threads of an iCloud account with the Google ones and opens one by its own account and ID", async () => {
      await boot({ inbox: inbox([thread("t1", "First unread", true), lunch]) });
      await waitForCount("#unread-threads li", 2);
      const open = await mock("thread", threadDetail("Lunch on Friday", "Noon at the usual place?", true));
      await rowOf("unread-threads", "Lunch on Friday").$(".subject").click();
      await waitForCalls(open);
      expect(await callsOf(open)).toEqual([{ account: icloud, id: lunch.id }]);
      await expect($("#thread-subject")).toHaveText("Lunch on Friday");
      await expect($("#messages .plain")).toHaveText("Noon at the usual place?");
    });

    it("lists the threads and not the login screen for an owner with an iCloud account and no Google account", async () => {
      await boot({ inbox: { ...inbox([lunch]), accounts: [], historyIds: {} }, icloud_accounts: [{ address: icloud }] });
      await waitForCount("#unread-threads li", 1);
      await expect($("#unread-threads")).toHaveText(expect.stringContaining("Lunch on Friday"));
      await expect($("#login")).not.toBeDisplayed();
    });

    it("shows the login screen when no account of either kind is left", async () => {
      await boot({ inbox: { ...inbox([]), accounts: [], historyIds: {} }, icloud_accounts: [] });
      await expect($("#login")).toBeDisplayed();
    });

    it("stays on the settings screen when a background load finds no account, and shows the login screen when switching to mail (#1904)", async () => {
      await $("#nav-settings").click();
      await expect($("#settings")).toBeDisplayed();
      await mock("inbox", { ...inbox([]), accounts: [], historyIds: {} });
      await mock("icloud_accounts", []);
      // The sync that says the account needs a login asks for a load; with the list hidden, it is the next round that loads.
      await loadByNeedsLogin();
      await syncRound();
      await waitForCalls("inbox");
      await waitForCalls("icloud_accounts");
      await browser.pause(300);
      await expect($("#settings")).toBeDisplayed();
      await expect($("#login")).not.toBeDisplayed();
      await $("#nav-mail").click();
      await expect($("#login")).toBeDisplayed();
    });

    // What the load of an iCloud account gives as its history ID is the position of its sync: the screen keeps it and gives it back as it is (M-13, #1575).
    const position = "1700:120";
    const withPosition = (threads = [thread("t1", "First unread", true), lunch]) => ({ ...inbox(threads), historyIds: { [account]: "100", [icloud]: position } });

    it("syncs an iCloud account from the position its load gave, as it syncs a Google account", async () => {
      await boot({ inbox: withPosition() });
      await waitForCount("#unread-threads li", 2);
      const sync = await mock("sync", { kind: "unchanged" });
      await syncRound();
      const calls = await waitForCalls(sync, 2);
      expect(calls).toHaveLength(2);
      expect(calls).toEqual(expect.arrayContaining([{ account, startHistoryId: "100" }, { account: icloud, startHistoryId: position }]));
    });

    it("syncs an owner who has an iCloud account and no Google account", async () => {
      await boot({ inbox: { ...withPosition([lunch]), accounts: [], historyIds: { [icloud]: position } }, icloud_accounts: [{ address: icloud }] });
      await waitForCount("#unread-threads li", 1);
      const sync = await mock("sync", { kind: "unchanged" });
      await syncRound();
      expect(await waitForCalls(sync)).toEqual([{ account: icloud, startHistoryId: position }]);
    });

    it("draws what a sync changed in an iCloud thread, takes one out, and gives the new position at the next round", async () => {
      const other = { ...thread("6f74686572406578616d706c65", "Other mail", true), account: icloud };
      await boot({ inbox: withPosition([lunch, other]) });
      await waitForCount("#unread-threads li", 2);
      await mock("sync", { kind: "changed", threads: [{ ...lunch, subject: "Lunch moved to Saturday" }], removed: [other.id], historyId: "1700:130" });
      await syncRound();
      await waitForCount("#unread-threads li", 1);
      await expect($("#unread-threads")).toHaveText(expect.stringContaining("Lunch moved to Saturday"));
      const sync = await mock("sync", { kind: "unchanged" });
      await syncRound();
      expect(await waitForCalls(sync, 2)).toEqual(expect.arrayContaining([{ account: icloud, startHistoryId: "1700:130" }]));
    });

    it("reads the list again when a sync says an iCloud account needs its password again, and syncs it no more until a load gives it a position", async () => {
      await boot({ inbox: withPosition() });
      await waitForCount("#unread-threads li", 2);
      const refused = "App 用パスワードが無効です。設定の iCloud タブで入れ直してください";
      await mock("inbox", { ...inbox(), failed: { [icloud]: refused } });
      const sync = await mock("sync", { kind: "needsLogin" });
      await syncRound();
      await waitForCalls(sync, 2);
      await waitForCard(refused);
      const calls = await callsOf(sync);
      await mock("sync", { kind: "unchanged" });
      await syncRound();
      expect(await waitForCalls("sync")).toEqual([{ account, startHistoryId: "100" }]);
      expect(calls.filter((c) => (c as { account: string }).account === icloud)).toHaveLength(1);
    });

    it("says in the card of the list what an iCloud account could not load, and still lists the Google threads", async () => {
      const refused = "App 用パスワードが無効です。設定の iCloud タブで入れ直してください";
      await boot({ inbox: { ...inbox(), failed: { [icloud]: refused } } });
      await waitForCount("#unread-threads li", 2);
      await waitForCard(refused);
      expect(await count(CARDS)).toBe(1);
    });
  });

  describe("the state of the list (M-1)", () => {
    const failing = { ...inbox(), failed: { [account]: "quota" } };
    // Fails the list's load while its rows are drawn: a sync that needs a login makes the list load again.
    async function failWithRows(message: string) {
      await mock("inbox", rejects(message));
      await loadByNeedsLogin();
      await waitForCard(message);
    }

    it("shows the loading note with a spinner, and no button, until the first load answers", async () => {
      await boot({ inbox: holds });
      await waitForCalls("inbox");
      await expect($("#threads")).toBeDisplayed();
      await expect($("#inbox-state")).toHaveText("読み込んでいます…");
      await expect($("#inbox-state .spin")).toBeDisplayed();
      await expect($("#inbox-state button")).not.toExist();
      await expect($("#threads li")).not.toExist();
      await release("inbox", inbox());
      await waitForCount("#unread-threads li", 2);
      await expect($("#inbox-state .pending")).not.toExist();
    });

    it("says there is no thread, with no spinner and no button, when the load answers with none", async () => {
      await boot({ inbox: inbox([]) });
      await expect($("#inbox-state")).toHaveText("受信トレイにスレッドはありません");
      await expect($("#inbox-state .spin")).not.toExist();
      await expect($("#inbox-state button")).not.toExist();
    });

    it("says there is no thread again when the last row is archived", async () => {
      await boot({ inbox: inbox([thread("t3", "Already read", false)]) });
      await waitForCount("#read-threads li", 1);
      await expect($("#inbox-state .feed-empty")).not.toExist();
      await mock("archive", true);
      const row = rowOf("read-threads", "Already read");
      await row.moveTo();
      await row.$(".archive-row").click();
      await expect($("#inbox-state")).toHaveText("受信トレイにスレッドはありません");
    });

    it("tells in a card that the load failed, with the error, that it is read again by itself, and a button, when the call failed and no row is drawn", async () => {
      await boot({ inbox: rejects("boom") });
      await waitForCard("読み込めませんでした: boom");
      await waitForCard("自動でも読み直します");
      expect(await textsOf(".error-card-action")).toEqual(["再読み込み"]);
      expect(await count(CARDS)).toBe(1);
      expect(await count(WARN_CARDS)).toBe(0);
      await expect($("#inbox-state")).not.toHaveText(expect.stringContaining("受信トレイにスレッドはありません"));
      await expect($("#inbox-state .pending")).not.toExist();
      await expect($("#threads li")).not.toExist();
      await waitForLog("boom");
    });

    it("loads the list at once with the button of the card, and the card goes when it works", async () => {
      await boot({ inbox: rejects("boom") });
      await expect($(".error-card-action")).toBeDisplayed();
      await mock("inbox", inbox());
      await $(".error-card-action").click();
      expect(await waitForCalls("inbox")).toHaveLength(1);
      await waitForCount("#unread-threads li", 2);
      await waitForCount(CARDS, 0);
      await expect($("#inbox-state .pending")).not.toExist();
    });

    it("keeps the card, and the button can be pressed again, when the button's load fails again", async () => {
      await boot({ inbox: rejects("boom") });
      await expect($(".error-card-action")).toBeDisplayed();
      await mock("inbox", rejects("again"));
      await $(".error-card-action").click();
      expect(await waitForCalls("inbox")).toHaveLength(1);
      await waitForCard("読み込めませんでした: again");
      expect(await count(CARDS)).toBe(1);
      await expect($(".error-card-action")).toBeEnabled();
    });

    it("keeps the focus on the same button while the button's load runs and fails with the same error", async () => {
      await boot({ inbox: rejects("boom") });
      await expect($(".error-card-action")).toBeDisplayed();
      await browser.execute(() => {
        const b = document.querySelector<HTMLElement>(".error-card-action")!;
        b.setAttribute("data-old", "");
        b.focus();
      });
      await browser.keys("Enter");
      expect(await waitForCalls("inbox")).toHaveLength(1);
      await browser.pause(300);
      await expect($(".error-card-action[data-old]")).toBeFocused();
      await expect($(".error-card-action")).toBeEnabled();
    });

    it("keeps the rows and tells the failure in a card with the button when a load fails", async () => {
      await failWithRows("boom");
      await waitForCard("自動でも読み直します");
      expect(await textsOf(".error-card-action")).toEqual(["再読み込み"]);
      await waitForCount("#unread-threads li", 2);
      await waitForCount("#read-threads li", 1);
      await expect($("#inbox-state .pending")).not.toExist();
    });

    it("names each account that failed in its answer, and keeps the rows of the others", async () => {
      await mock("inbox", failing);
      await loadByNeedsLogin();
      await waitForCard(`読み込めませんでした: ${account}: quota`);
      await expect($(".error-card-action")).toBeDisplayed();
      await waitForCount("#unread-threads li", 2);
    });

    it("loads again with the button of the card, and the card goes when it works", async () => {
      await failWithRows("boom");
      await mock("inbox", inbox());
      await $(".error-card-action").click();
      expect(await waitForCalls("inbox")).toHaveLength(1);
      await waitForCount(CARDS, 0);
      await waitForCount("#unread-threads li", 2);
    });

    it("stays as a card when another screen is shown and the list comes back, and goes when a load works", async () => {
      await failWithRows("boom");
      await $("#nav-settings").click();
      await expect($("#inbox-state")).not.toBeDisplayed();
      expect(await count(CARDS)).toBe(1);
      await $("#nav-mail").click();
      expect(await count(CARDS)).toBe(1);
      await mock("inbox", inbox());
      await $(".error-card-action").click();
      await waitForCalls("inbox");
      await waitForCount(CARDS, 0);
      await $("#nav-settings").click();
      await $("#nav-mail").click();
      expect(await count(CARDS)).toBe(0);
    });

    it("stays as a card while a thread tab is open beside the list", async () => {
      await failWithRows("boom");
      await mock("thread", threadDetail("Already read", "Old news", false));
      await rowOf("read-threads", "Already read").$(".subject").click();
      await expect($("#thread")).toBeDisplayed();
      await expect($("#threads")).toBeDisplayed();
      expect(await count("#inbox-state > *")).toBe(0);
      expect(await count(CARDS)).toBe(1);
    });
  });

  describe("a failing sync", () => {
    // The sync fails one round after another; each round has been answered when this returns.
    async function failRounds(from: number, to: number) {
      const sync = await mock("sync", rejects("offline"));
      for (let n = from; n <= to; n++) {
        await syncRound();
        await waitForCalls(sync, n - from + 1);
        await browser.pause(300);
      }
    }
    const syncLines = async () => (await logged()).filter((l) => l.message.includes("自動同期に失敗しています"));

    it("writes it to the log at the third round in a row, and shows no card", async () => {
      await failRounds(1, 2);
      expect(await syncLines()).toEqual([]);
      await failRounds(3, 3);
      await waitForLog("自動同期に失敗しています");
      expect(await syncLines()).toEqual([{ level: "error", source: "inbox", message: "自動同期に失敗しています: offline" }]);
      await expect($(CARDS)).not.toExist();
    });

    it("writes it once while it keeps failing, and again when it fails three rounds after working", async () => {
      await failRounds(1, 4);
      expect(await syncLines()).toHaveLength(1);
      await mock("sync", { kind: "unchanged" });
      await syncRound();
      await waitForCalls("sync");
      await failRounds(1, 3);
      await browser.waitUntil(async () => (await syncLines()).length === 2);
      await expect($(CARDS)).not.toExist();
    });
  });

  describe("a load that failed", () => {
    // `inbox` calls since the last `mock("inbox")`, after a pause long enough for a call to have been made.
    const loads = async () => {
      await browser.pause(300);
      return callsOf("inbox");
    };

    it("is repeated by the sync round after 60 seconds, then after 120 seconds, and no more once it worked", async () => {
      await mock("inbox", rejects("boom"));
      await loadByNeedsLogin();
      await waitForCard("boom");
      await mock("inbox", rejects("boom"));
      await syncRound();
      expect(await loads()).toEqual([]);
      await clockAfter(30_000);
      await syncRound();
      expect(await loads()).toEqual([]);
      await clockAfter(70_000);
      await syncRound();
      expect(await waitForCalls("inbox")).toHaveLength(1);
      await waitForCard("boom");
      // It failed again: the wait doubled to 120 seconds from that load, so 70 seconds later is too early.
      await clockAfter(140_000);
      await syncRound();
      expect(await loads()).toHaveLength(1);
      await mock("inbox", inbox());
      await clockAfter(200_000);
      await syncRound();
      expect(await waitForCalls("inbox")).toHaveLength(1);
      await waitForCount(CARDS, 0);
      // It worked: nothing is repeated any more.
      await clockAfter(500_000);
      await syncRound();
      expect(await loads()).toHaveLength(1);
    });

    it("is repeated when an account of the answer failed, until none fails", async () => {
      const failing = { ...inbox(), failed: { [account]: "quota" } };
      await mock("inbox", failing);
      await loadByNeedsLogin();
      await mock("inbox", failing);
      await clockAfter(70_000);
      await syncRound();
      expect(await waitForCalls("inbox")).toHaveLength(1);
      // Still failing, and the last load was just now: the next try waits for 120 seconds.
      await syncRound();
      expect(await loads()).toHaveLength(1);
      await mock("inbox", inbox());
      await clockAfter(200_000);
      await syncRound();
      expect(await waitForCalls("inbox")).toHaveLength(1);
      await clockAfter(500_000);
      await syncRound();
      expect(await loads()).toHaveLength(1);
    });
  });

  describe("writing a new mail (M-11)", () => {
    const other = "other@example.com";
    const chips = (kind: "to" | "cc" | "bcc") => textsOf(`#new-mail-${kind}-field .mail-reply-chip > span`);
    const compose = async () => {
      await $("#mail-compose").click();
      await expect($("#new-mail")).toBeDisplayed();
    };
    // Starts the app with two accounts, so that the sender can be chosen.
    const bootTwoAccounts = async () => {
      await boot({ inbox: { ...inbox(), accounts: [account, other] } });
      await waitForCount("#unread-threads li", 2);
    };

    it("opens from 作成 in the header of the list, in the area of the detail with a header of its own, and not as a dialog", async () => {
      await expect($("#mail-compose")).toHaveAttribute("aria-label", "作成");
      await compose();
      await expect($("#threads")).not.toBeDisplayed();
      await expect($("#inbox-header")).not.toBeDisplayed();
      await expect($("#new-mail-header")).toBeDisplayed();
      await expect($("#new-mail-header")).toHaveAttribute("data-tauri-drag-region", "deep");
      await expect($("#new-mail-header h1")).toHaveText("新規メッセージ");
      await expect($("#new-mail-back")).toBeDisplayed();
      await expect($("#new-mail-discard")).toBeDisplayed();
      const layout = await browser.execute(() => {
        const box = (id: string) => document.getElementById(id)!.getBoundingClientRect();
        return {
          inMain: document.getElementById("main")!.contains(document.getElementById("new-mail")),
          footAtBottom: box("new-mail-foot").bottom === box("main").bottom,
          placeholders: [...document.querySelectorAll("#new-mail input, #new-mail textarea")].filter((e) => e.hasAttribute("placeholder")).length,
        };
      });
      expect(layout).toEqual({ inMain: true, footAtBottom: true, placeholders: 0 });
      await expect($("#new-mail-send")).toBeDisabled();
    });

    it("shows the sender as text when there is one account", async () => {
      await compose();
      await expect($("#new-mail-from-text")).toHaveText(account);
      await expect($("#new-mail-from-select")).not.toBeDisplayed();
    });

    it("lets the sender be chosen among the accounts, the first one being chosen at the start", async () => {
      await bootTwoAccounts();
      await compose();
      await expect($("#new-mail-from-text")).not.toBeDisplayed();
      expect(await textsOf("#new-mail-from-select option")).toEqual([account, other]);
      expect(await browser.execute(() => (document.getElementById("new-mail-from-select") as HTMLSelectElement).value)).toBe(account);
    });

    it("adds an address as a chip with Enter, a comma or by leaving the field, opens Cc and Bcc, and takes a chip off", async () => {
      await compose();
      await $("#new-mail-to-input").setValue("dan@example.com");
      await browser.keys(["Enter"]);
      await $("#new-mail-to-input").setValue("erin@example.com,");
      expect(await chips("to")).toEqual(["dan@example.com", "erin@example.com"]);
      await expect($("#new-mail-cc-row")).not.toBeDisplayed();
      await $("#new-mail-cc-open").click();
      await expect($("#new-mail-cc-row")).toBeDisplayed();
      await expect($("#new-mail-cc-open")).not.toBeDisplayed();
      await $("#new-mail-cc-input").setValue("fay@example.com");
      await $("#new-mail-subject").click();
      expect(await chips("cc")).toEqual(["fay@example.com"]);
      await $('[aria-label="dan@example.com を外す"]').click();
      expect(await chips("to")).toEqual(["erin@example.com"]);
    });

    it("sends the mail with the sender, the recipients, the subject and the text, and goes back to the list", async () => {
      const send = await mock("send_mail", true);
      await compose();
      await $("#new-mail-to-input").setValue("dan@example.com");
      await browser.keys(["Enter"]);
      await $("#new-mail-cc-open").click();
      await $("#new-mail-cc-input").setValue("erin@example.com");
      await browser.keys(["Enter"]);
      await $("#new-mail-bcc-open").click();
      await $("#new-mail-bcc-input").setValue("fay@example.com");
      await $("#new-mail-subject").setValue("Hello");
      await $("#new-mail-body").setValue("Line one\nLine two");
      await expect($("#new-mail-send")).toBeEnabled();
      await $("#new-mail-send").click();
      expect(await waitForCalls(send)).toEqual([
        { account, mail: { to: ["dan@example.com"], cc: ["erin@example.com"], bcc: ["fay@example.com"], subject: "Hello", body: "Line one\nLine two" } },
      ]);
      await expect($("#threads")).toBeDisplayed();
      await expect($("#new-mail")).not.toBeDisplayed();
      await expect($("#inbox-header")).toBeDisplayed();
      await expect($(".toast")).toHaveText(expect.stringContaining("送信しました"));
      await expect($(CARDS)).not.toExist();
    });

    it("sends from the account chosen", async () => {
      await bootTwoAccounts();
      const send = await mock("send_mail", true);
      await compose();
      // Sets the select as the user does (value, then change); the real WebView's select popup is not driven.
      await browser.execute(
        (id, v) => {
          if (!window.__e2e_once__(id)) return;
          const select = document.getElementById("new-mail-from-select") as HTMLSelectElement;
          select.value = v;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        },
        onceId(),
        other,
      );
      await $("#new-mail-to-input").setValue("dan@example.com");
      await browser.keys(["Enter"]);
      await $("#new-mail-body").setValue("Hi");
      await $("#new-mail-send").click();
      expect(await waitForCalls(send)).toEqual([{ account: other, mail: { to: ["dan@example.com"], cc: [], bcc: [], subject: "", body: "Hi" } }]);
    });

    it("cannot be sent while the text is blank or while the mail goes out", async () => {
      const send = await mock("send_mail", holds);
      await compose();
      await $("#new-mail-to-input").setValue("dan@example.com");
      await expect($("#new-mail-send")).toBeDisabled();
      await $("#new-mail-body").setValue("Hi");
      await expect($("#new-mail-send")).toBeEnabled();
      await $("#new-mail-send").click();
      await waitForCalls(send);
      await expect($("#new-mail-send")).toBeDisabled();
      await release(send, true);
      await expect($("#threads")).toBeDisplayed();
    });

    it("shows the error and keeps what was written when the send fails", async () => {
      await mock("send_mail", rejects("宛先がありません"));
      await compose();
      await $("#new-mail-subject").setValue("Hello");
      await $("#new-mail-body").setValue("Hi");
      await $("#new-mail-send").click();
      await expect($(CARD)).toHaveText("宛先がありません");
      await expect($("#new-mail")).toBeDisplayed();
      await expect($("#new-mail-subject")).toHaveValue("Hello");
      await expect($("#new-mail-body")).toHaveValue("Hi");
      await expect($("#new-mail-send")).toBeEnabled();
    });

    it("keeps what was written when the account must log in again", async () => {
      const send = await mock("send_mail", null);
      await compose();
      await $("#new-mail-body").setValue("Hi");
      await $("#new-mail-send").click();
      await waitForCalls(send);
      await expect($("#new-mail-send")).toBeEnabled();
      await expect($("#new-mail")).toBeDisplayed();
      await expect($("#new-mail-body")).toHaveValue("Hi");
    });

    it("goes back to the list with 戻る and with 破棄, calling nothing, and opens empty the next time", async () => {
      const send = await mock("send_mail", true);
      for (const button of ["new-mail-back", "new-mail-discard"]) {
        await compose();
        await $("#new-mail-to-input").setValue("dan@example.com");
        await browser.keys(["Enter"]);
        await $("#new-mail-subject").setValue("Hello");
        await $("#new-mail-body").setValue("Hi");
        await $(`#${button}`).click();
        await expect($("#threads")).toBeDisplayed();
        await expect($("#new-mail")).not.toBeDisplayed();
        await compose();
        expect(await chips("to")).toEqual([]);
        await expect($("#new-mail-subject")).toHaveValue("");
        await expect($("#new-mail-body")).toHaveValue("");
        await expect($("#new-mail-send")).toBeDisabled();
        await $("#new-mail-back").click();
      }
      expect(await callsOf(send)).toEqual([]);
    });

    it("stays when the list loads again behind it", async () => {
      await compose();
      await $("#new-mail-body").setValue("Hi");
      await mock("inbox", inbox());
      // The sync that says the account needs a login asks for a load; with the list hidden, it is the next round that loads.
      await loadByNeedsLogin();
      await syncRound();
      await waitForCalls("inbox");
      await browser.pause(300);
      await expect($("#new-mail")).toBeDisplayed();
      await expect($("#new-mail-body")).toHaveValue("Hi");
    });
  });
});

// M-13: the rows of an iCloud account take the same operations as a Gmail row, with the iCloud address as the account.
describe("inbox of an iCloud account", () => {
  beforeEach(async () => {
    await boot({ inbox: icloudInbox(), icloud_accounts: [{ address: icloudAccount }] });
    await waitForCount("#unread-threads li", 2);
  });

  it("archives a row with the iCloud address through archive, and brings it back with Cmd+Z through unarchive", async () => {
    const archive = await mock("archive", true);
    const unarchive = await mock("unarchive", true);
    await rowOf("unread-threads", "First unread").$(".archive-row").click();
    await waitForCount("#unread-threads li", 1);
    expect(await waitForCalls(archive)).toEqual([{ account: icloudAccount, id: "i1" }]);
    await expect($(".toast")).toHaveText(expect.stringContaining("元に戻す"));
    await pressUndo();
    expect(await waitForCalls(unarchive)).toEqual([{ account: icloudAccount, id: "i1" }]);
    await waitForCount("#unread-threads li", 2);
  });

  it("trashes a row with the iCloud address through trash", async () => {
    const trash = await mock("trash", true);
    await rowOf("unread-threads", "Second unread").$(".trash-row").click();
    await waitForCount("#unread-threads li", 1);
    expect(await waitForCalls(trash)).toEqual([{ account: icloudAccount, id: "i2" }]);
    await expect($(".toast")).toHaveText(expect.stringContaining("ゴミ箱へ移動しました"));
  });

  it("makes a task from a row with the iCloud address and the thread's ID through todoist_task_from_mail", async () => {
    const make = await mock("todoist_task_from_mail", true);
    const row = rowOf("unread-threads", "First unread");
    await row.moveTo();
    await row.$(".todo-row").click();
    expect(await waitForCalls(make)).toEqual([{ account: icloudAccount, threadId: "i1", subject: "First unread" }]);
  });

  it("writes a new mail from the iCloud account when there is no Google account, and sends it with the iCloud address", async () => {
    const send = await mock("send_mail", true);
    await $("#mail-compose").click();
    await expect($("#new-mail")).toBeDisplayed();
    await expect($("#new-mail-from-text")).toHaveText(icloudAccount);
    await $("#new-mail-to-input").setValue("dan@example.com");
    await browser.keys(["Enter"]);
    await $("#new-mail-subject").setValue("Hello");
    await $("#new-mail-body").setValue("Hi");
    await $("#new-mail-send").click();
    expect(await waitForCalls(send)).toEqual([{ account: icloudAccount, mail: { to: ["dan@example.com"], cc: [], bcc: [], subject: "Hello", body: "Hi" } }]);
    await expect($("#threads")).toBeDisplayed();
  });

  it("offers the Google accounts and then the iCloud ones as the sender", async () => {
    await boot({ inbox: inbox(), icloud_accounts: [{ address: icloudAccount }] });
    await waitForCount("#unread-threads li", 2);
    await $("#mail-compose").click();
    await expect($("#new-mail")).toBeDisplayed();
    expect(await textsOf("#new-mail-from-select option")).toEqual([account, icloudAccount]);
    await expect($("#new-mail-from-select")).toHaveValue(account);
  });

  it("makes every unread thread read with set_read, one request each, with the iCloud address", async () => {
    const setRead = await mock("set_read", true);
    await $("#mail-mark-all").click();
    await waitForCount("#unread-threads li", 0);
    expect(await waitForCalls(setRead, 2)).toEqual([
      { account: icloudAccount, id: "i1", read: true },
      { account: icloudAccount, id: "i2", read: true },
    ]);
  });

  it("asks sync about the account with its position, and stops asking once the account is unlinked in the settings", async () => {
    const sync = await mock("sync", { kind: "unchanged" });
    await syncRound();
    expect(await waitForCalls(sync)).toEqual([{ account: icloudAccount, startHistoryId: "1700:5" }]);

    await mock("icloud_check", { state: "ok" });
    await mock("icloud_accounts", [{ address: icloudAccount }]);
    await $("#nav-settings").click();
    await $("#settings-tab-icloud").click();
    await waitForCalls("icloud_accounts");
    await mock("icloud_remove_account", []);
    // The list is read again after the unlink, and it no longer has the account.
    await mock("inbox", { ...icloudInbox(), threads: [], historyIds: {} });
    await $(`button[aria-label="${icloudAccount} の接続を解除"]`).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await waitForCalls("icloud_remove_account");
    await waitForCount("#icloud-accounts .item-name", 0);

    await mock("sync", { kind: "unchanged" });
    await syncRound();
    await browser.pause(500);
    expect(await callsOf("sync")).toEqual([]);
  });
});
