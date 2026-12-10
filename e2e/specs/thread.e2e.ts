import { account, openMail, callsOf, claudeKeyReady, icloudAccount, icloudInbox, claudeLoggedOut, claudeReady, connection, count, holds, inbox, mock, mocks, onceId, rejects, release, rowOf, sendPopout, textsOf, threadDetail, threadLoaded, waitForCalls, waitForCount, CARDS, CARD, waitForCard, waitForLog } from "../support";
import type { HeldThread } from "../../ts/bindings/HeldThread";
import type { ThreadRefresh } from "../../ts/bindings/ThreadRefresh";

describe("thread", () => {
  beforeEach(async () => {
    await openMail({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  it("opens an unread thread, shows subject and body, and marks it read", async () => {
    const open = await mock("thread", threadDetail("First unread", "Hello from Alice", true));
    const setRead = await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await expect($("#thread-subject")).toHaveText("First unread");
    await threadLoaded();
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    await waitForCalls(open);
    expect(await callsOf(open)).toContainEqual({ account, id: "t1" });
    await waitForCalls(setRead);
    expect(await callsOf(setRead)).toContainEqual({ account, id: "t1", read: true });
    await waitForCount("#unread-threads li", 1);
  });

  it("opens the thread in a detail modal with the account address at the left and closes it with ×", async () => {
    await mock("thread", threadDetail("First unread", "Hello from Alice", true));
    await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($("#mail-header")).not.toExist();
    await expect($("#back")).not.toExist();
    expect(await count("#mail-split, #mail-tabbar, #mail-tabs")).toBe(0);
    await expect($(".detail-modal-scrim")).toBeDisplayed();
    await expect($(".detail-modal")).toHaveAttribute("role", "dialog");
    await expect($(".detail-modal")).toHaveAttribute("aria-modal", "true");
    await expect($(".detail-modal-context")).toHaveText(account);
    await expect($("#mail-side")).not.toBeDisplayed();
    await $(".detail-modal-close").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    await expect($("#threads")).toBeDisplayed();
  });

  it("puts the operations in the modal header above the subject, without Slack or back", async () => {
    await mock("thread", threadDetail("First unread", "Hello from Alice", true));
    await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    const layout = await browser.execute(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const ids = (s: string) => [...document.querySelectorAll(s)].map((b) => b.id);
      return {
        actions: ids(".detail-modal-actions > button:not([hidden])"),
        aboveSubject: box(".detail-modal-head").bottom <= box("#thread-head").top,
      };
    });
    expect(layout).toEqual({
      actions: ["trash", "archive"],
      aboveSubject: true,
    });
  });

  it("keeps the modal header with the operations fixed above the scrolling area while a long mail scrolls", async () => {
    await mock("thread", threadDetail("First unread", Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n"), true));
    await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    const tops = () =>
      browser.execute(() => ({
        head: Math.round(document.querySelector(".detail-modal-head")!.getBoundingClientRect().top),
        subject: Math.round(document.getElementById("thread-head")!.getBoundingClientRect().top),
      }));
    const before = await tops();
    await browser.execute(() => {
      document.getElementById("mail-pane")!.scrollTop = 600;
    });
    const after = await tops();
    expect(after.head).toBe(before.head);
    expect(after.subject).toBeLessThan(before.subject - 100);
    for (const id of ["#trash", "#archive"]) await expect($(id)).toBeDisplayedInViewport();
  });

  it("opens a read thread without marking it read", async () => {
    const open = await mock("thread", threadDetail("Already read", "Old news", false));
    const setRead = await mock("set_read", true);
    await rowOf("read-threads", "Already read").$(".subject").click();
    await expect($("#thread-subject")).toHaveText("Already read");
    await threadLoaded();
    await waitForCalls(open);
    expect(await callsOf(open)).toContainEqual({ account, id: "t3" });
    expect(await callsOf(setRead)).toHaveLength(0);
  });

  it("fetches the images of a remembered, authenticated sender by itself, with no bar", async () => {
    const url = "https://images.example.com/a.png";
    const shown = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
    const base = threadDetail("Already read", "", false);
    const [first] = base.messages;
    const html = { ...first, html: true, authenticated: true, body: `<p>Hi</p><img src="${url}">` };
    const [, , fetch] = await mocks({ thread: { ...base, messages: [html] }, image_sender_known: [first.from], fetch_images: { [url]: shown } });
    await rowOf("read-threads", "Already read").$(".subject").click();
    await expect($("#thread-subject")).toHaveText("Already read");
    await threadLoaded();
    expect(await waitForCalls(fetch)).toEqual([{ urls: [url] }]);
    await browser.waitUntil(
      () => browser.execute(() => document.querySelector<HTMLIFrameElement>("#messages iframe")?.contentDocument?.querySelector("img")?.getAttribute("src")?.startsWith("data:") ?? false),
      { timeoutMsg: "the image was not swapped for its data: URI" },
    );
    expect(await count(".images-bar")).toBe(0);
  });
});

describe("thread of an iCloud account", () => {
  beforeEach(async () => {
    await openMail({ inbox: icloudInbox(), icloud_accounts: [{ address: icloudAccount }] });
    await waitForCount("#unread-threads li", 2);
  });

  it("opens an unread thread with the iCloud address and marks it read with set_read", async () => {
    const open = await mock("thread", threadDetail("First unread", "Hello from Alice", true));
    const setRead = await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    expect(await waitForCalls(open)).toContainEqual({ account: icloudAccount, id: "i1" });
    expect(await waitForCalls(setRead)).toContainEqual({ account: icloudAccount, id: "i1", read: true });
    await waitForCount("#unread-threads li", 1);
  });

  it("sends a reply with the iCloud address as the account and the iCloud thread's ID", async () => {
    await mock("thread", threadDetail("First unread", "Hello from Alice", false));
    const send = await mock("send_mail", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await $("#mail-reply-open").click();
    const field = $("#mail-reply-body-input .ProseMirror");
    await browser.waitUntil(async () => (await field.getAttribute("contenteditable")) === "true");
    await field.click();
    await browser.keys("Thanks".split(""));
    await $("#mail-reply-send").click();
    const [call] = await waitForCalls(send);
    expect(call).toMatchObject({ account: icloudAccount, mail: { subject: "First unread", body: "Thanks\n", markdown: true, replyThreadId: "i1" } });
  });

  it("archives and trashes the open thread with the iCloud address", async () => {
    const [, , archive, trash] = await mocks({
      thread: threadDetail("First unread", "Hello from Alice", true),
      set_read: true,
      archive: true,
      trash: true,
    });
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await $("#archive").click();
    expect(await waitForCalls(archive)).toEqual([{ account: icloudAccount, id: "i1" }]);
    await expect($("#threads")).toBeDisplayed();
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await threadLoaded();
    await $("#trash").click();
    expect(await waitForCalls(trash)).toEqual([{ account: icloudAccount, id: "i2" }]);
    await expect($("#threads")).toBeDisplayed();
  });
});

// WebKit calls no listener inside the frame, so the checks read its document the way `routeLinks` does.
describe("thread HTML body", () => {
  beforeEach(async () => {
    await openMail({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  async function openHtml(body: string) {
    const base = threadDetail("First unread", "", true);
    await mock("thread", { ...base, messages: [{ ...base.messages[0], html: true, body }] });
    await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          // The mail's body carries `data-ready` and the frame's load (the links are routed in it) is over; the frame starts as an empty, loaded document.
          const doc = document.querySelector<HTMLIFrameElement>("#messages iframe")?.contentDocument;
          return !!doc?.body?.hasAttribute("data-ready") && doc.readyState === "complete";
        }),
      { timeoutMsg: "the frame never loaded the body" },
    );
  }
  const links = () =>
    browser.execute(() =>
      [...document.querySelector<HTMLIFrameElement>("#messages iframe")!.contentDocument!.querySelectorAll("a")].map((a) => ({
        href: a.getAttribute("href"),
        target: a.getAttribute("target"),
        title: a.getAttribute("title"),
        text: a.textContent,
      })),
    );
  const fontIn = (selector: string) =>
    browser.execute((s) => {
      const style = getComputedStyle(document.querySelector<HTMLIFrameElement>("#messages iframe")!.contentDocument!.querySelector(s)!);
      return { family: style.fontFamily.replace(/"/g, ""), size: style.fontSize };
    }, selector);

  it("makes the http(s) URL that stands as text a link that goes the way of every link", async () => {
    await openHtml(
      '<body data-ready><p id="a">See https://example.com/a?x=1&amp;y=2, and (https://example.com/b).</p><p>HTTP://EXAMPLE.COM/Up</p>',
    );
    expect(await links()).toEqual([
      { href: "https://example.com/a?x=1&y=2", target: "_top", title: "https://example.com/a?x=1&y=2", text: "https://example.com/a?x=1&y=2" },
      { href: "https://example.com/b", target: "_top", title: "https://example.com/b", text: "https://example.com/b" },
      { href: "HTTP://EXAMPLE.COM/Up", target: "_top", title: "http://example.com/Up", text: "HTTP://EXAMPLE.COM/Up" },
    ]);
    const text = await browser.execute(() => document.querySelector<HTMLIFrameElement>("#messages iframe")!.contentDocument!.getElementById("a")!.textContent);
    expect(text).toBe("See https://example.com/a?x=1&y=2, and (https://example.com/b).");
  });

  it("does not wrap a URL that is in a link, and keeps the link as it is", async () => {
    await openHtml(
      '<body data-ready><p><a href="https://example.com/c?r=1">https://example.com/c</a> and <a href="https://example.com/d">go to <b>https://example.com/d</b></a></p>',
    );
    const found = await links();
    expect(found.map((a) => a.href)).toEqual(["https://example.com/c?r=1", "https://example.com/d"]);
    expect(found.every((a) => a.target === "_top")).toBe(true);
    const nested = await browser.execute(() => document.querySelector<HTMLIFrameElement>("#messages iframe")!.contentDocument!.querySelectorAll("a a").length);
    expect(nested).toBe(0);
  });

  it("does not wrap what is not an http(s) URL, or a URL where a link has no place", async () => {
    await openHtml(
      "<body data-ready><p>ftp://example.com/e mailto:bob@example.com www.example.com javascript:alert(1) example.com/f</p>" +
        "<textarea>https://example.com/g</textarea><title>https://example.com/h</title><style>/* https://example.com/i */ p { margin: 0 }</style>" +
        '<svg><text id="s">https://example.com/j</text></svg><button>https://example.com/k</button><p>and the tag &lt;img src=x&gt; https://example.com/l</p>',
    );
    expect((await links()).map((a) => a.href)).toEqual(["https://example.com/l"]);
    const inFrame = await browser.execute(() => {
      const doc = document.querySelector<HTMLIFrameElement>("#messages iframe")!.contentDocument!;
      return { img: doc.querySelectorAll("img").length, style: [...doc.querySelectorAll("style")].pop()!.textContent, area: doc.querySelector("textarea")!.value };
    });
    expect(inFrame).toEqual({ img: 0, style: "/* https://example.com/i */ p { margin: 0 }", area: "https://example.com/g" });
  });

  it("draws a mail that names no font in Gmail's, and lets a font the mail names win", async () => {
    await openHtml(
      '<body data-ready><p id="plain">Plain</p><p id="own" style="font-family: Georgia, serif; font-size: 20px">Own</p>' +
        '<font id="face" face="Courier">Face</font><table><tr><td id="cell">Cell</td></tr></table>',
    );
    // The mail has no DOCTYPE, so the table is also checked: quirks mode would give it the browser's size.
    expect(await fontIn("#plain")).toEqual({ family: "Arial, Helvetica, sans-serif", size: "13px" });
    expect(await fontIn("#cell")).toEqual({ family: "Arial, Helvetica, sans-serif", size: "13px" });
    expect(await fontIn("#own")).toEqual({ family: "Georgia, serif", size: "20px" });
    expect((await fontIn("#face")).family).toContain("Courier");
  });

  it("lets the style of the mail itself win over the default font, also for a mail with a DOCTYPE", async () => {
    await openHtml(
      '<!DOCTYPE html><html><head><style>body { font-family: Verdana; font-size: 20px }</style></head><body data-ready><p id="p">Text</p></body></html>',
    );
    expect(await fontIn("#p")).toEqual({ family: "Verdana", size: "20px" });
  });
});

describe("thread loading", () => {
  const headerButtons = ["#trash", "#archive"];

  beforeEach(async () => {
    await openMail({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  it("opens the detail pane at once with the subject, the sender and a note while keeping the list visible, and puts the messages in their place when the thread arrives", async () => {
    const open = await mock("thread", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(open);
    await expect($("#thread")).toBeDisplayed();
    await expect($("#threads")).toBeDisplayed();
    await expect($("#thread-subject")).toHaveText("First unread");
    await expect($("#messages .msg-head .name")).toHaveText("Alice");
    await expect($("#messages .msg-loading")).toHaveText("読み込んでいます…");
    expect(await count("#messages .msg-bars span")).toBe(3);
    for (const id of headerButtons) await expect($(id)).toBeDisabled();
    await expect($(".detail-modal-close")).toBeEnabled();
    await release(open, threadDetail("First unread", "Hello from Alice", false));
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    await threadLoaded();
    expect(await count("#messages .msg-loading")).toBe(0);
    expect(await count("#messages .msg-bars")).toBe(0);
    for (const id of headerButtons) await expect($(id)).toBeEnabled();
  });

  it("shows the error in a card, with no note in the body's place, when the thread cannot be read, and keeps the action buttons disabled", async () => {
    await mock("thread", rejects("Gmail に届きません"));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCard("Gmail に届きません");
    await expect($("#thread-subject")).toHaveText("First unread");
    await threadLoaded();
    expect(await count("#messages .msg-loading")).toBe(0);
    expect(await count("#messages article")).toBe(0);
    for (const id of headerButtons) await expect($(id)).toBeDisabled();
    await expect($(".detail-modal-close")).toBeEnabled();
    await $(".detail-modal-close").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    await expect($("#threads")).toBeDisplayed();
  });

  it("retries loading the thread when the same row is clicked again after closing the modal on a load failure", async () => {
    await mock("thread", rejects("Gmail に届きません"));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCard("Gmail に届きません");
    await threadLoaded();
    expect(await count("#messages article")).toBe(0);
    await $(".detail-modal-close").click();
    const retry = await mock("thread", threadDetail("First unread", "Hello after retry", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await expect($("#messages .plain")).toHaveText("Hello after retry");
    await threadLoaded();
    expect(await waitForCalls(retry)).toEqual([{ account, id: "t1" }]);
    for (const id of headerButtons) await expect($(id)).toBeEnabled();
  });

  it("closes the modal while the thread loads, and does not draw the answer that arrives later", async () => {
    const open = await mock("thread", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(open);
    await $(".detail-modal-close").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    await release(open, threadDetail("First unread", "Hello from Alice", false));
    await browser.pause(300);
    await expect($("#threads")).toBeDisplayed();
    await expect($("#thread")).not.toBeDisplayed();
    expect(await count("#messages .plain")).toBe(0);
  });

  it("does not draw the answer of an earlier thread over the one opened after it, nor its failure", async () => {
    const open = await mock("thread", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(open);
    await $(".detail-modal-next").click();
    await waitForCalls(open, 2);
    await release(open, rejects("読めません"));
    await browser.pause(300);
    await expect($("#thread-subject")).toHaveText("Second unread");
    await expect($("#messages .msg-loading")).toBeDisplayed();
    expect(await count(CARDS)).toBe(0);
    await release(open, threadDetail("Second unread", "Second body", false));
    await expect($("#messages .plain")).toHaveText("Second body");
  });

  it("stays on the screen the user moved to when the answer says the account must log in again", async () => {
    const open = await mock("thread", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(open);
    await browser.execute(() => document.getElementById("nav-todo")!.click());
    await expect($("#todo")).toBeDisplayed();
    await release(open, null);
    await browser.pause(300);
    await expect($("#todo")).toBeDisplayed();
    await expect($("#threads")).not.toBeDisplayed();
  });

  it("does not draw the answer that arrives later when the account is removed in the settings while its thread loads", async () => {
    const open = await mock("thread", holds);
    const remove = await mock("remove_account", null);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(open);
    await browser.execute(() => document.getElementById("nav-settings")!.click());
    await $(`button[aria-label="${account} の接続を解除"]`).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await waitForCalls(remove);
    await expect($("#settings")).toBeDisplayed();
    await release(open, threadDetail("First unread", "Hello from Alice", false));
    await browser.pause(300);
    await expect($("#settings")).toBeDisplayed();
    expect(await count("#messages .plain")).toBe(0);
    await $("#nav-mail").click();
    await expect($("#threads")).toBeDisplayed();
    await expect($("#thread")).not.toBeDisplayed();
  });
});

describe("thread held from an earlier open", () => {
  const headerButtons = ["#trash", "#archive"];
  const held = (body: string): HeldThread => ({ stamp: 7, thread: threadDetail("First unread", body, false) });
  const answer = (unread: boolean, thread: ThreadRefresh["thread"]): ThreadRefresh => ({ unread, thread });
  // Marks the message on screen, so that a draw that replaced it can be told from one that left it.
  const markMessage = () => browser.execute(() => document.querySelector("#messages article")!.setAttribute("data-e2e", "drawn-first"));
  const markedMessages = () => count('#messages article[data-e2e="drawn-first"]');

  beforeEach(async () => {
    await openMail({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  it("draws the held copy at once, with no note and the buttons enabled, and asks Gmail again", async () => {
    const [, refresh, open] = await mocks({ thread_held: held("Hello from Alice"), thread_refresh: holds, thread: rejects("held, so not asked") });
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(refresh);
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    await threadLoaded();
    expect(await count("#messages .msg-loading")).toBe(0);
    for (const id of headerButtons) await expect($(id)).toBeEnabled();
    expect(await callsOf(refresh)).toEqual([{ account, id: "t1", stamp: 7 }]);
    expect(await callsOf(open)).toEqual([]);
  });

  it("leaves the messages as they are when Gmail's answer is the same, and marks the thread read when the answer says it is unread", async () => {
    const [, refresh, setRead] = await mocks({ thread_held: held("Hello from Alice"), thread_refresh: holds, set_read: true });
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(refresh);
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    await markMessage();
    expect(await callsOf(setRead)).toEqual([]);
    await release(refresh, answer(true, null));
    expect(await waitForCalls(setRead)).toEqual([{ account, id: "t1", read: true }]);
    expect(await markedMessages()).toBe(1);
    await expect($(CARDS)).not.toExist();
  });

  it("draws the thread again when Gmail's answer differs", async () => {
    await mock("thread_held", held("Hello from Alice"));
    const refresh = await mock("thread_refresh", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(refresh);
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    await markMessage();
    await release(refresh, answer(false, threadDetail("First unread, answered", "A new reply", false)));
    await expect($("#messages .plain")).toHaveText("A new reply");
    await expect($("#thread-subject")).toHaveText("First unread, answered");
    expect(await markedMessages()).toBe(0);
    for (const id of headerButtons) await expect($(id)).toBeEnabled();
  });

  it("keeps the held copy and writes the error to the log, with no card, when Gmail cannot be asked", async () => {
    await mock("thread_held", held("Hello from Alice"));
    const refresh = await mock("thread_refresh", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(refresh);
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    await markMessage();
    await release(refresh, rejects("Gmail に届きません"));
    await waitForLog("Gmail に届きません");
    await expect($(CARDS)).not.toExist();
    expect(await markedMessages()).toBe(1);
    for (const id of headerButtons) await expect($(id)).toBeEnabled();
  });

  it("goes to the list when the answer says the account must log in again", async () => {
    await mock("thread_held", held("Hello from Alice"));
    const refresh = await mock("thread_refresh", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(refresh);
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    await release(refresh, null);
    await expect($("#threads")).toBeDisplayed();
    await expect($("#thread")).not.toBeDisplayed();
  });

  it("does not draw the answer for a held thread over the thread opened after it", async () => {
    await mock("thread_held", held("Hello from Alice"));
    const refresh = await mock("thread_refresh", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(refresh);
    await mock("thread_held", null);
    const open = await mock("thread", holds);
    await $(".detail-modal-next").click();
    await waitForCalls(open);
    await release(refresh, answer(true, threadDetail("First unread", "A new reply", true)));
    await browser.pause(300);
    await expect($("#thread-subject")).toHaveText("Second unread");
    await expect($("#messages .msg-loading")).toBeDisplayed();
    expect(await count("#messages .plain")).toBe(0);
    await release(open, threadDetail("Second unread", "Second body", false));
    await expect($("#messages .plain")).toHaveText("Second body");
  });

  it("ignores the answer for a held thread that was archived while Gmail was asked", async () => {
    const [, refresh, archive] = await mocks({ thread_held: held("Hello from Alice"), thread_refresh: holds, archive: true });
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(refresh);
    await expect($("#messages .plain")).toHaveText("Hello from Alice");
    await $("#archive").click();
    expect(await waitForCalls(archive)).toEqual([{ account, id: "t1" }]);
    await expect($("#threads")).toBeDisplayed();
    await release(refresh, rejects("Gmail に届きません"));
    await browser.pause(300);
    await expect($(CARDS)).not.toExist();
    await expect($("#threads")).toBeDisplayed();
  });
});

describe("thread AI summary", () => {
  const summary = { points: ["見積書の確認を求めています。", "期限は 11 月 5 日です。"] };
  // Oldest first, as Gmail gives them: a plain-text one and an HTML one with a style and a script.
  const quote = (subject: string) => {
    const base = threadDetail(subject, "Please confirm the quote", false);
    const [older] = base.messages;
    const newer = {
      ...older,
      id: "m2",
      from: "Bob <bob@example.com>",
      fromName: "Bob",
      fromAddress: "bob@example.com",
      dateMs: older.dateMs + 600_000,
      html: true,
      body: "<style>p { color: red }</style><p>Newest</p><script>x()</script><p>reply&nbsp;here</p>text<div>next</div><table><tr><td>100</td><td>200</td></tr></table>",
    };
    return { ...base, messages: [older, newer] };
  };
  const summaryButton = () => $("#thread-summary");
  const card = () => $("#mail-summary");

  async function open(row: "First unread" | "Second unread", detail: ReturnType<typeof quote>) {
    await mock("thread", detail);
    await rowOf("unread-threads", row).$(".subject").click();
    await expect($("#thread")).toBeDisplayed();
    await expect($("#thread-subject")).toHaveText(detail.subject);
    await threadLoaded();
  }

  beforeEach(async () => {
    await openMail({ inbox: inbox(), claude_status: claudeReady });
    await waitForCount("#unread-threads li", 2);
  });

  it("hides the icon while Claude is not logged in", async () => {
    await openMail({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
    await open("First unread", quote("Quote"));
    await expect($("#trash")).toBeDisplayed();
    await expect(summaryButton()).not.toBeDisplayed();
  });

  it("shows the icon first in the row of operations while Claude is logged in", async () => {
    await open("First unread", quote("Quote"));
    await expect(summaryButton()).toBeDisplayed();
    await expect(summaryButton()).toHaveAttribute("aria-label", "AI 要約");
    const order = await browser.execute(() => [...document.querySelectorAll(".detail-modal-actions > button:not([hidden])")].map((b) => b.id));
    expect(order).toEqual(["thread-summary", "trash", "archive"]);
  });

  it("disables the icon until the thread arrives", async () => {
    const open = await mock("thread", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(open);
    await expect(summaryButton()).toBeDisplayed();
    await expect(summaryButton()).toBeDisabled();
    await release(open, quote("Quote"));
    await expect($("#thread-subject")).toHaveText("Quote");
    await expect(summaryButton()).toBeEnabled();
  });

  it("follows the Claude state while a thread is open", async () => {
    await open("First unread", quote("Quote"));
    await expect(summaryButton()).toBeDisplayed();
    // The recheck button is on the settings screen; click it in the page as the settings screen would.
    const recheck = () => browser.execute(() => document.getElementById("claude-recheck")!.click());
    await mock("claude_connection", connection("subscription", claudeLoggedOut, { state: "none" }));
    await recheck();
    await expect(summaryButton()).not.toBeDisplayed();
    await mock("claude_connection", connection("subscription", claudeReady, { state: "none" }));
    await recheck();
    await expect(summaryButton()).toBeDisplayed();
  });

  it("shows the icon and sends the thread while an API key is in use", async () => {
    await openMail({ inbox: inbox(), claude_status: claudeKeyReady });
    await waitForCount("#unread-threads li", 2);
    const detail = quote("Quote");
    await open("First unread", detail);
    await expect(summaryButton()).toBeDisplayed();
    const call = await mock("claude_summarize_mail", summary);
    await summaryButton().click();
    expect(await waitForCalls(call)).toHaveLength(1);
    await waitForCount("#mail-summary li", 2);
    expect(await textsOf("#mail-summary li")).toEqual(summary.points);
  });

  it("sends the thread only when the icon is pressed, as text, and shows the points", async () => {
    const detail = quote("Quote");
    await open("First unread", detail);
    const call = await mock("claude_summarize_mail", summary);
    await expect(card()).not.toBeDisplayed();
    expect(await callsOf(call)).toHaveLength(0);
    await summaryButton().click();
    const [older, newer] = detail.messages;
    expect(await waitForCalls(call)).toEqual([
      {
        subject: "Quote",
        messages: [
          { from: older.from, dateMs: older.dateMs, text: "Please confirm the quote" },
          { from: newer.from, dateMs: newer.dateMs, text: "Newest\n\nreply here\ntext\nnext\n\n100 200" },
        ],
      },
    ]);
    await waitForCount("#mail-summary li", 2);
    expect(await textsOf("#mail-summary li")).toEqual(summary.points);
    expect(await textsOf("#mail-summary .summary-head")).toEqual(["AI 要約"]);
  });

  it("draws the points as plain text, never as HTML or links", async () => {
    await open("First unread", quote("Quote"));
    await mock("claude_summarize_mail", { points: ["<b>bold</b> https://example.com/x"] });
    await summaryButton().click();
    await waitForCount("#mail-summary li", 1);
    expect(await textsOf("#mail-summary li")).toEqual(["<b>bold</b> https://example.com/x"]);
    expect(await count("#mail-summary b, #mail-summary a")).toBe(0);
  });

  it("shows a failure in a card with a retry button, and sends again on retry", async () => {
    await open("First unread", quote("Quote"));
    await mock("claude_summarize_mail", rejects("Claude が時間内に終わりませんでした"));
    await summaryButton().click();
    await waitForCard("要約できませんでした: Claude が時間内に終わりませんでした");
    await expect(card()).not.toBeDisplayed();
    expect(await textsOf(".error-card-action")).toEqual(["やり直す"]);
    const retry = await mock("claude_summarize_mail", summary);
    await $(".error-card-action").click();
    expect(await waitForCalls(retry)).toHaveLength(1);
    await waitForCount("#mail-summary li", 2);
    expect(await textsOf("#mail-summary li")).toEqual(summary.points);
    await waitForCount(CARDS, 0);
  });

  it("takes the card of a failure off with its close button, and the icon sends again", async () => {
    await open("First unread", quote("Quote"));
    const call = await mock("claude_summarize_mail", rejects("Claude が時間内に終わりませんでした"));
    await summaryButton().click();
    await waitForCard("Claude が時間内に終わりませんでした");
    await $(".error-card-close").click();
    await waitForCount(CARDS, 0);
    expect(await callsOf(call)).toHaveLength(1);
    await summaryButton().click();
    expect(await waitForCalls(call, 2)).toHaveLength(2);
  });

  it("takes the card of a failure off when the modal is closed", async () => {
    await open("First unread", quote("Quote"));
    await mock("claude_summarize_mail", rejects("Claude が時間内に終わりませんでした"));
    await summaryButton().click();
    await waitForCard("Claude が時間内に終わりませんでした");
    await $(".detail-modal-close").click();
    await waitForCount(CARDS, 0);
  });

  it("shows a kept summary again with the icon, or when the thread is reopened, without sending it again", async () => {
    const detail = quote("Quote");
    await open("First unread", detail);
    const call = await mock("claude_summarize_mail", summary);
    await summaryButton().click();
    await waitForCount("#mail-summary li", 2);
    await $("#mail-summary .icon-btn").click();
    await expect(card()).not.toBeDisplayed();
    await summaryButton().click();
    await waitForCount("#mail-summary li", 2);
    await $(".detail-modal-close").click();
    await open("First unread", detail);
    await waitForCount("#mail-summary li", 2);
    expect(await callsOf(call)).toHaveLength(1);
  });

  it("starts again with no card when the thread got a new message, and sends the new thread when the icon is pressed", async () => {
    const detail = quote("Quote");
    await open("First unread", detail);
    const call = await mock("claude_summarize_mail", summary);
    await summaryButton().click();
    await waitForCount("#mail-summary li", 2);
    await $(".detail-modal-close").click();
    const [older, newer] = detail.messages;
    const reply = { ...newer, id: "m3", dateMs: newer.dateMs + 600_000, html: false, body: "Thanks, got it" };
    await open("First unread", { ...detail, messages: [older, newer, reply] });
    await expect(card()).not.toBeDisplayed();
    await summaryButton().click();
    const calls = (await waitForCalls(call, 2)) as { messages: { text: string }[] }[];
    expect(calls).toHaveLength(2);
    expect(calls[1].messages.map((m) => m.text)).toContain("Thanks, got it");
    await waitForCount("#mail-summary li", 2);
  });

  it("does not start a second summary while one is being made", async () => {
    await open("First unread", quote("Quote"));
    const call = await mock("claude_summarize_mail", holds);
    await summaryButton().click();
    await waitForCalls(call);
    await summaryButton().click();
    expect(await callsOf(call)).toHaveLength(1);
    expect(await textsOf("#mail-summary")).toEqual(["Claude が要約しています…"]);
    expect(await count("#mail-summary .icon-btn")).toBe(0);
    await release(call, summary);
    await waitForCount("#mail-summary li", 2);
  });

  it("does not draw a result that arrives after another thread was opened, and shows it when its thread is opened again", async () => {
    const detail = quote("Quote");
    await open("First unread", detail);
    const call = await mock("claude_summarize_mail", holds);
    await summaryButton().click();
    await waitForCalls(call);
    await mock("thread", quote("Other"));
    await $(".detail-modal-next").click();
    await expect($("#thread-subject")).toHaveText("Other");
    await threadLoaded();
    await release(call, summary);
    await expect(card()).not.toBeDisplayed();
    await mock("thread", detail);
    await $(".detail-modal-prev").click();
    await expect($("#thread-subject")).toHaveText(detail.subject);
    await threadLoaded();
    await waitForCount("#mail-summary li", 2);
    expect(await callsOf(call)).toHaveLength(1);
  });
});

describe("thread reply field", () => {
  const alice = "Alice <alice@example.com>";
  const chips = (kind: "to" | "cc" | "bcc") => textsOf(`#mail-reply-${kind}-field .mail-reply-chip > span`);
  const pickMode = (value: "one" | "all") =>
    browser.execute((v) => {
      const select = document.getElementById("mail-reply-mode") as HTMLSelectElement;
      select.value = v;
      select.dispatchEvent(new Event("change"));
    }, value);
  const field = () => $("#mail-reply-body-input .ProseMirror");
  const tool = (name: string) => $(`#mail-reply-body-tools [aria-label="${name}"]`);
  const editable = () => field().getAttribute("contenteditable");
  const write = async (text: string) => {
    await browser.waitUntil(async () => (await editable()) === "true");
    await field().click();
    await browser.keys(text.split(""));
  };
  const fieldText = () => browser.execute(() => (document.querySelector("#mail-reply-body-input .ProseMirror") as HTMLElement).innerText.trim());
  const fieldIs = (text: string) => browser.waitUntil(async () => (await fieldText()) === text, { timeoutMsg: `the field never held "${text}"` });
  const pressSend = () =>
    browser.execute((id) => {
      if (!window.__e2e_once__(id)) return;
      const isMac = /Mac/.test(navigator.platform);
      document.querySelector("#mail-reply-body-input .ProseMirror")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true }));
    }, onceId());
  const milkdownRead = () => browser.execute("return typeof TsunagiaiMilkdown !== 'undefined'");
  const edges = () =>
    browser.execute(() => {
      const box = (id: string) => document.getElementById(id)!.getBoundingClientRect();
      return {
        replyBottom: Math.round(box("mail-reply").bottom),
        mainBottom: Math.round(box("mail-pane").bottom),
        replyTop: box("mail-reply").top,
        actionsBottom: document.querySelector(".detail-modal-head")!.getBoundingClientRect().bottom,
        replyHeight: box("mail-reply").height,
        mainHeight: box("mail-pane").height,
        bodyBottom: box("mail-reply-body").bottom,
        footTop: document.querySelector(".mail-reply-foot")!.getBoundingClientRect().top,
      };
    });

  async function open(detail = threadDetail("First unread", "Hello from Alice", false), row: "First unread" | "Second unread" = "First unread", shown = true) {
    const call = await mock("thread", detail);
    await rowOf("unread-threads", row).$(".subject").click();
    await expect($("#thread-subject")).toHaveText(detail.subject);
    await threadLoaded();
    if (shown) await $("#mail-reply-open").click();
    return call;
  }
  const twoMessages = () => {
    const older = threadDetail("First unread", "Hello from Alice", false);
    return { ...older, messages: [...older.messages, { ...older.messages[0], id: "m2", from: "me@example.com", fromName: "", fromAddress: "me@example.com", body: "Thanks", snippet: "Thanks" }] };
  };

  beforeEach(async () => {
    await openMail({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  it("hides the field when the thread arrives, with one reply button at the right of the date of the latest message, and shows it with the cursor in the text when the button is pressed", async () => {
    await open(twoMessages(), "First unread", false);
    await expect($("#mail-reply")).not.toBeDisplayed();
    expect(await count("#mail-reply-open")).toBe(1);
    await expect($("#mail-reply-open")).toHaveAttribute("aria-label", "返信");
    const place = await browser.execute(() => {
      const button = document.getElementById("mail-reply-open")!;
      const head = button.closest(".msg-head")!;
      const latest = document.querySelector("#messages article")!;
      return {
        inLatest: latest.contains(button),
        afterDate: button.getBoundingClientRect().left >= head.querySelector(".when")!.getBoundingClientRect().right,
        sameRow: Math.abs(button.getBoundingClientRect().top - head.querySelector(".when")!.getBoundingClientRect().top) < 12,
      };
    });
    expect(place).toEqual({ inLatest: true, afterDate: true, sameRow: true });
    await $("#mail-reply-open").click();
    await expect($("#mail-reply")).toBeDisplayed();
    await browser.waitUntil(async () => (await editable()) === "true");
    expect(await browser.execute(() => document.activeElement === document.querySelector("#mail-reply-body-input .ProseMirror"))).toBe(true);
    await expect($$("#messages article")[0]).not.toHaveElementClass("folded");
  });

  it("takes half the height of the area, fills it with the text, and shows the field at the bottom with the recipients of a reply, and no Cc or Bcc", async () => {
    await open();
    await expect($("#mail-reply")).toBeDisplayed();
    expect(await browser.execute(() => (document.getElementById("mail-reply-mode") as HTMLSelectElement).value)).toBe("one");
    expect(await textsOf("#mail-reply-mode option")).toEqual(["返信", "全員に返信"]);
    expect(await chips("to")).toEqual(["Alice"]);
    await expect($("#mail-reply-cc-row")).not.toBeDisplayed();
    await expect($("#mail-reply-bcc-row")).not.toBeDisplayed();
    await expect($("#mail-reply-cc-open")).toBeDisplayed();
    await expect($("#mail-reply-bcc-open")).toBeDisplayed();
    await expect($("#mail-reply-send")).toBeDisabled();
    await fieldIs("");
    const { replyBottom, mainBottom, replyTop, actionsBottom, replyHeight, mainHeight, bodyBottom, footTop } = await edges();
    expect(replyBottom).toBe(mainBottom);
    expect(replyTop).toBeGreaterThan(actionsBottom);
    expect(Math.abs(replyHeight - mainHeight / 2)).toBeLessThanOrEqual(2);
    expect(footTop - bodyBottom).toBeLessThanOrEqual(2);
  });

  it("keeps the field at the bottom of the area, under the row of operations, while a long mail scrolls", async () => {
    await open(threadDetail("First unread", Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n"), false));
    const before = await edges();
    expect(before.replyBottom).toBe(before.mainBottom);
    // Half of the area, not of the thread, which is far taller than the area here.
    expect(Math.abs(before.replyHeight - before.mainHeight / 2)).toBeLessThanOrEqual(2);
    await browser.execute(() => {
      document.getElementById("mail-pane")!.scrollTop = 600;
    });
    const after = await edges();
    expect(after.replyBottom).toBe(after.mainBottom);
    expect(Math.abs(after.replyHeight - after.mainHeight / 2)).toBeLessThanOrEqual(2);
    await expect($("#mail-reply-send")).toBeDisplayedInViewport();
    await expect($("#trash")).toBeDisplayedInViewport();
    await browser.execute(() => {
      const pane = document.getElementById("mail-pane")!;
      pane.scrollTop = pane.scrollHeight;
    });
    const end = await browser.execute(() => ({
      lastBottom: [...document.querySelectorAll("#messages article")].pop()!.getBoundingClientRect().bottom,
      replyTop: document.getElementById("mail-reply")!.getBoundingClientRect().top,
    }));
    expect(end.lastBottom).toBeLessThanOrEqual(end.replyTop + 1);
  });

  it("shows no field until the thread arrives, and none on the list", async () => {
    const call = await mock("thread", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(call);
    await expect($("#mail-reply")).not.toBeDisplayed();
    await release(call, threadDetail("First unread", "Hello from Alice", false));
    await expect($("#mail-reply-open")).toBeDisplayed();
    await expect($("#mail-reply")).not.toBeDisplayed();
    await $("#mail-reply-open").click();
    await expect($("#mail-reply")).toBeDisplayed();
    await $(".detail-modal-close").click();
    await expect($("#mail-reply")).not.toBeDisplayed();
  });

  it("switches to a reply to all with its recipients in To and Cc, and back to a reply", async () => {
    await open();
    await pickMode("all");
    expect(await chips("to")).toEqual(["Alice", "Bob"]);
    await expect($("#mail-reply-cc-row")).toBeDisplayed();
    expect(await chips("cc")).toEqual(["Carol"]);
    await expect($("#mail-reply-cc-open")).not.toBeDisplayed();
    await pickMode("one");
    expect(await chips("to")).toEqual(["Alice"]);
    expect(await chips("cc")).toEqual([]);
  });

  it("opens Cc and Bcc, adds an address as a chip with Enter, a comma or by leaving the field, and takes a chip off", async () => {
    await open();
    await $("#mail-reply-cc-open").click();
    await expect($("#mail-reply-cc-row")).toBeDisplayed();
    await expect($("#mail-reply-cc-open")).not.toBeDisplayed();
    await $("#mail-reply-cc-input").setValue("dan@example.com");
    await browser.keys(["Enter"]);
    expect(await chips("cc")).toEqual(["dan@example.com"]);
    await expect($("#mail-reply-cc-input")).toHaveValue("");
    await $("#mail-reply-cc-input").setValue("fay@example.com,");
    expect(await chips("cc")).toEqual(["dan@example.com", "fay@example.com"]);
    await expect($("#mail-reply-cc-input")).toHaveValue("");
    await $("#mail-reply-bcc-open").click();
    await $("#mail-reply-bcc-input").setValue("eve@example.com");
    await field().click();
    expect(await chips("bcc")).toEqual(["eve@example.com"]);
    await $('[aria-label="dan@example.com を外す"]').click();
    expect(await chips("cc")).toEqual(["fay@example.com"]);
    await $('[aria-label="Alice を外す"]').click();
    expect(await chips("to")).toEqual([]);
  });

  it("sends the reply with the recipients, the subject and the thread, empties the field and reads the thread again", async () => {
    const open_ = await open();
    const send = await mock("send_mail", true);
    await mock("thread", twoMessages());
    await pickMode("all");
    await $("#mail-reply-bcc-open").click();
    await $("#mail-reply-bcc-input").setValue("eve@example.com");
    await write("Thanks");
    await expect($("#mail-reply-send")).toBeEnabled();
    await $("#mail-reply-send").click();
    expect(await waitForCalls(send)).toEqual([
      {
        account,
        mail: {
          to: [alice, "Bob <bob@example.com>"],
          cc: ["carol@example.com"],
          bcc: ["eve@example.com"],
          subject: "First unread",
          body: "Thanks\n",
          markdown: true,
          replyThreadId: "t1",
        },
      },
    ]);
    await waitForCount("#messages article", 2);
    expect(await callsOf(open_)).toHaveLength(1);
    await expect($("#mail-reply")).not.toBeDisplayed();
    await fieldIs("");
    await expect($("#mail-reply-send")).toBeDisabled();
    expect(await chips("to")).toEqual(["Alice"]);
    expect(await chips("bcc")).toEqual([]);
    await expect($("#mail-reply-bcc-row")).not.toBeDisplayed();
    await expect($(CARDS)).not.toExist();
  });

  it("cannot be sent twice while the mail goes out", async () => {
    await open();
    const send = await mock("send_mail", holds);
    await write("Thanks");
    await $("#mail-reply-send").click();
    await waitForCalls(send);
    await expect($("#mail-reply-send")).toBeDisabled();
    expect(await editable()).toBe("false");
    await expect(tool("太字")).toBeDisabled();
    await pressSend();
    expect(await callsOf(send)).toHaveLength(1);
    await release(send, true);
    await fieldIs("");
  });

  it("sends what the toolbar made as Markdown with markdown true", async () => {
    await open();
    const send = await mock("send_mail", true);
    await mock("thread", twoMessages());
    await write("Hello");
    await browser.keys(["Meta", "a"]);
    await tool("太字").click();
    await expect($("#mail-reply-body-input strong")).toHaveText("Hello");
    await $("#mail-reply-send").click();
    expect(await waitForCalls(send)).toEqual([
      { account, mail: { to: [alice], cc: [], bcc: [], subject: "First unread", body: "**Hello**\n", markdown: true, replyThreadId: "t1" } },
    ]);
  });

  it("sends with Cmd+Enter (Ctrl+Enter off macOS), and not while the text is blank", async () => {
    await open();
    const send = await mock("send_mail", true);
    await mock("thread", twoMessages());
    await expect($("#mail-reply-send")).toBeDisabled();
    await write("  ");
    await expect($("#mail-reply-send")).toBeDisabled();
    await pressSend();
    await browser.pause(300);
    expect(await callsOf(send)).toHaveLength(0);
    await browser.keys(["Meta", "a"]);
    await browser.keys(["G", "o"]);
    await expect($("#mail-reply-send")).toBeEnabled();
    await pressSend();
    expect(await waitForCalls(send)).toEqual([
      { account, mail: { to: [alice], cc: [], bcc: [], subject: "First unread", body: "Go\n", markdown: true, replyThreadId: "t1" } },
    ]);
  });

  it("reads Milkdown when the reply field is first opened, and not before", async () => {
    await open(threadDetail("First unread", "Hello from Alice", false), "First unread", false);
    expect(await milkdownRead()).toBe(false);
    await $("#mail-reply-open").click();
    await browser.waitUntil(milkdownRead);
    await browser.waitUntil(async () => (await editable()) === "true");
    await expect($(CARDS)).not.toExist();
  });

  it("does not read the thread again, nor draw it, when the modal was closed while the reply went out", async () => {
    const open_ = await open();
    const send = await mock("send_mail", holds);
    await write("Thanks");
    await $("#mail-reply-send").click();
    await waitForCalls(send);
    await $(".detail-modal-close").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    await release(send, true);
    await browser.pause(300);
    expect(await callsOf(open_)).toHaveLength(1);
    await expect($("#mail-reply")).not.toBeDisplayed();
    await expect($(CARDS)).not.toExist();
  });

  it("keeps what was written on the same thread opened again while the reply went out, and does not read the thread again", async () => {
    await open();
    const send = await mock("send_mail", holds);
    await write("Thanks");
    await $("#mail-reply-send").click();
    await waitForCalls(send);
    await $(".detail-modal-close").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    const again = await open(threadDetail("First unread", "Hello from Alice", false), "First unread", false);
    await $("#mail-reply-cc-open").click();
    await $("#mail-reply-cc-input").setValue("dan@example.com,");
    await browser.waitUntil(async () => (await editable()) === "true");
    await field().click();
    await browser.keys(["Meta", "a"]);
    await browser.keys("Again".split(""));
    await release(send, true);
    await browser.pause(300);
    expect(await callsOf(again)).toHaveLength(1);
    await fieldIs("Again");
    expect(await chips("cc")).toEqual(["dan@example.com"]);
    await expect($("#mail-reply-send")).toBeEnabled();
    await expect($(CARDS)).not.toExist();
  });

  it("shows the address in the chip of a Reply-To that is not the sender's, as Rust labels it", async () => {
    const detail = threadDetail("First unread", "Hello from Alice", false);
    const list = { label: "Alice <list@example.net>", mailbox: "Alice <list@example.net>" };
    await open({ ...detail, reply: { one: { to: [list], cc: [] }, all: { to: [list], cc: [] } } });
    expect(await chips("to")).toEqual(["Alice <list@example.net>"]);
  });

  it("shows the error and keeps the text and the recipients when the send fails, and does not read the thread again", async () => {
    const open_ = await open();
    await mock("send_mail", rejects("宛先の形式が正しくありません: x"));
    await $("#mail-reply-cc-open").click();
    await $("#mail-reply-cc-input").setValue("x");
    await write("Thanks");
    await $("#mail-reply-send").click();
    await expect($(CARD)).toHaveText("宛先の形式が正しくありません: x");
    await fieldIs("Thanks");
    expect(await chips("to")).toEqual(["Alice"]);
    expect(await chips("cc")).toEqual(["x"]);
    await expect($("#mail-reply-send")).toBeEnabled();
    expect(await callsOf(open_)).toHaveLength(1);
  });

  it("keeps the text when the account must log in again", async () => {
    await open();
    const send = await mock("send_mail", null);
    await write("Thanks");
    await $("#mail-reply-send").click();
    await waitForCalls(send);
    await expect($("#mail-reply-send")).toBeEnabled();
    await fieldIs("Thanks");
  });

  it("empties the field with 破棄: the text, Cc and Bcc, and the recipients of a reply", async () => {
    await open();
    await pickMode("all");
    await $("#mail-reply-bcc-open").click();
    await $("#mail-reply-bcc-input").setValue("eve@example.com");
    await write("Thanks");
    await $("#mail-reply-discard").click();
    await expect($("#mail-reply")).not.toBeDisplayed();
    await fieldIs("");
    expect(await browser.execute(() => (document.getElementById("mail-reply-mode") as HTMLSelectElement).value)).toBe("one");
    expect(await chips("to")).toEqual(["Alice"]);
    await expect($("#mail-reply-cc-row")).not.toBeDisplayed();
    await expect($("#mail-reply-bcc-row")).not.toBeDisplayed();
    expect(await chips("bcc")).toEqual([]);
    await expect($("#mail-reply-send")).toBeDisabled();
  });

  it("starts empty on the thread opened after another", async () => {
    await open();
    await write("Thanks");
    await mock("thread", threadDetail("Second unread", "Second body", false));
    await $(".detail-modal-next").click();
    await expect($("#thread-subject")).toHaveText("Second unread");
    await threadLoaded();
    await $("#mail-reply-open").click();
    await fieldIs("");
    expect(await chips("to")).toEqual(["Alice"]);
  });

  it("keeps what was written when Gmail's answer draws the held thread again", async () => {
    const held: HeldThread = { stamp: 7, thread: threadDetail("First unread", "Hello from Alice", false) };
    await mock("thread_held", held);
    const refresh = await mock("thread_refresh", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(refresh);
    await expect($("#mail-reply")).not.toBeDisplayed();
    await $("#mail-reply-open").click();
    await expect($("#mail-reply")).toBeDisplayed();
    await write("Thanks");
    await $('[aria-label="Alice を外す"]').click();
    await release(refresh, { unread: false, thread: threadDetail("First unread", "A new reply", false) } satisfies ThreadRefresh);
    await expect($("#messages .plain")).toHaveText("A new reply");
    await expect($("#mail-reply")).toBeDisplayed();
    await fieldIs("Thanks");
    expect(await chips("to")).toEqual([]);
  });
});

describe("mail detail modal (M-14)", () => {
  const field = () => $("#mail-reply-body-input .ProseMirror");
  const fieldText = () => browser.execute(() => (document.querySelector("#mail-reply-body-input .ProseMirror") as HTMLElement).innerText.trim());
  const write = async (text: string) => {
    await browser.waitUntil(async () => (await field().getAttribute("contenteditable")) === "true");
    await field().click();
    await browser.keys(text.split(""));
  };

  beforeEach(async () => {
    await openMail({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  it("opens a thread in the modal with one-line full-width rows, .selected only on the open row, and no .tabbed or side pane", async () => {
    expect(await count("#mail-split, #mail-tabbar, #mail-tabs, .detail-modal-scrim")).toBe(0);
    await expect($("#mail-side")).not.toBeDisplayed();
    await expect($("#mail-screen")).toHaveElementClass("side-off");

    const rowLayout = () =>
      browser.execute(() => {
        const li = document.querySelector<HTMLElement>("#unread-threads li")!;
        const from = li.querySelector<HTMLElement>(".from")!.getBoundingClientRect();
        const subject = li.querySelector<HTMLElement>(".subject")!.getBoundingClientRect();
        return {
          twoLines: subject.top >= from.bottom - 2,
          tabbed: li.classList.contains("tabbed"),
          selected: li.classList.contains("selected"),
        };
      });

    expect(await rowLayout()).toEqual({ twoLines: false, tabbed: false, selected: false });

    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($(".detail-modal-scrim")).toBeDisplayed();
    await expect($(".detail-modal")).toHaveAttribute("role", "dialog");
    await expect($(".detail-modal")).toHaveAttribute("aria-modal", "true");
    await expect($(".detail-modal-context")).toHaveText(account);
    await expect($(".detail-modal-body > #mail-pane")).toBeDisplayed();
    await expect($("#mail-side")).not.toBeDisplayed();
    await expect($("#mail-screen")).toHaveElementClass("side-off");
    expect(await rowLayout()).toEqual({ twoLines: false, tabbed: false, selected: true });

    await $(".detail-modal-close").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    expect(await rowLayout()).toEqual({ twoLines: false, tabbed: false, selected: false });
  });

  it("moves to the previous and next threads in list order (unread then read) and disables the button at each end", async () => {
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($("#thread-subject")).toHaveText("First unread");
    await expect($(".detail-modal-prev")).toBeDisabled();
    await expect($(".detail-modal-next")).toBeEnabled();

    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await $(".detail-modal-next").click();
    await threadLoaded();
    await expect($("#thread-subject")).toHaveText("Second unread");
    await expect($(".detail-modal-prev")).toBeEnabled();
    await expect($(".detail-modal-next")).toBeEnabled();
    await expect(rowOf("unread-threads", "Second unread")).toHaveElementClass("selected");
    await expect(rowOf("unread-threads", "First unread")).not.toHaveElementClass("selected");

    await mock("thread", threadDetail("Already read", "Body 3", false));
    await $(".detail-modal-next").click();
    await threadLoaded();
    await expect($("#thread-subject")).toHaveText("Already read");
    await expect($(".detail-modal-prev")).toBeEnabled();
    await expect($(".detail-modal-next")).toBeDisabled();
    await expect(rowOf("read-threads", "Already read")).toHaveElementClass("selected");

    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await $(".detail-modal-prev").click();
    await threadLoaded();
    await expect($("#thread-subject")).toHaveText("Second unread");
    await expect($(".detail-modal-prev")).toBeEnabled();
    await expect($(".detail-modal-next")).toBeEnabled();
  });

  it("closes the modal with ×, Escape (closing an open menu first), and clicking the scrim", async () => {
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await $(".detail-modal-close").click();
    await expect($(".detail-modal-scrim")).not.toExist();

    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await $(".detail-modal-more").click();
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    await browser.keys("Escape");
    await expect($('.menu[role="menu"]')).not.toExist();
    await expect($(".detail-modal-scrim")).toBeDisplayed();
    await browser.keys("Escape");
    await expect($(".detail-modal-scrim")).not.toExist();

    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await browser.execute(() => document.querySelector<HTMLElement>(".detail-modal-scrim")!.click());
    await expect($(".detail-modal-scrim")).not.toExist();
  });

  it("closes the modal when the thread is archived or trashed", async () => {
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await mock("archive", true);
    await $("#archive").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    await waitForCount("#unread-threads li", 1);

    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await threadLoaded();
    await mock("trash", true);
    await $("#trash").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    await waitForCount("#unread-threads li", 0);
  });

  it("keeps reply mode, recipients, body and attachments across prev/next and modal close, and discards them on 破棄", async () => {
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await $("#mail-reply-open").click();
    await browser.execute(() => {
      const s = document.getElementById("mail-reply-mode") as HTMLSelectElement;
      s.value = "all";
      s.dispatchEvent(new Event("change"));
    });
    await $("#mail-reply-bcc-open").click();
    await $("#mail-reply-bcc-input").setValue("bcc1@example.com");
    await browser.keys(["Enter"]);
    await write("Draft one");
    await mock("mail_attach_pick", [{ name: "a.pdf", size: 3, data: btoa("pdf") }]);
    await $("#mail-reply-attach-open").click();
    await browser.waitUntil(async () => (await textsOf("#mail-reply-attach .mail-attach-chip > span:first-child")).length === 1);

    // Moving to the next thread starts clean and keeps the first thread's draft.
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await $(".detail-modal-next").click();
    await threadLoaded();
    await expect($("#mail-reply")).not.toBeDisplayed();
    await $("#mail-reply-open").click();
    await write("Draft two");

    // Moving back restores the first thread's draft and attachment.
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await $(".detail-modal-prev").click();
    await threadLoaded();
    await expect($("#mail-reply")).toBeDisplayed();
    expect(await browser.execute(() => (document.getElementById("mail-reply-mode") as HTMLSelectElement).value)).toBe("all");
    expect(await textsOf("#mail-reply-bcc-field .mail-reply-chip > span")).toEqual(["bcc1@example.com"]);
    await browser.waitUntil(async () => (await fieldText()) === "Draft one");
    expect(await textsOf("#mail-reply-attach .mail-attach-chip > span:first-child")).toEqual(["a.pdf"]);

    // Closing the modal preserves the draft and attachment on reopen.
    await $(".detail-modal-close").click();
    await expect($(".detail-modal-scrim")).not.toExist();
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($("#mail-reply")).toBeDisplayed();
    await browser.waitUntil(async () => (await fieldText()) === "Draft one");
    expect(await textsOf("#mail-reply-attach .mail-attach-chip > span:first-child")).toEqual(["a.pdf"]);

    // Pressing 破棄 discards the draft and attachment.
    await $("#mail-reply-discard").click();
    await expect($("#mail-reply")).not.toBeDisplayed();
    await $(".detail-modal-close").click();
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($("#mail-reply")).not.toBeDisplayed();
  });

  it("switches to the mail screen and opens the modal when a left-menu mail card is pressed", async () => {
    await $("#nav-orca").click();
    await expect($("#mail-screen")).not.toBeDisplayed();
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await $$("#left-mail-cards .left-item-open")[0].click();
    await expect($("#mail-screen")).toBeDisplayed();
    await expect($(".detail-modal-scrim")).toBeDisplayed();
    await threadLoaded();
    await expect($("#thread-subject")).toHaveText("First unread");
    await expect($("#messages .plain")).toHaveText("Body 1");
  });
});

describe("mail popout (M-15)", () => {
  const windowOf = (id: string, title: string, acct = account) => ({
    tab: `mail:${acct}/${id}`,
    project: "mail",
    title,
    status: "done",
    label: "",
    environment: null,
    files: null,
    content: { kind: "mail", account: acct, id },
  });

  async function openThread(listId: "unread-threads" | "read-threads", subject: string, body: string) {
    await mock("thread", threadDetail(subject, body, false));
    await rowOf(listId, subject).$(".subject").click();
    await threadLoaded();
    await expect($(".detail-modal-scrim")).toBeDisplayed();
  }

  async function popOutCurrent() {
    await $(".detail-modal-more").click();
    await $('.menu[role="menu"] button').click();
  }

  beforeEach(async () => {
    await openMail({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
    await mock("set_read", true);
  });

  it("opens the more menu, calls orca_popout_open, and closes the modal", async () => {
    await openThread("unread-threads", "First unread", "Body 1");
    await $(".detail-modal-more").click();
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["別ウィンドウで開く"]);
    expect(await count('.menu[role="menu"] svg')).toBe(1);

    const opened = await mock("orca_popout_open", "tab-1");
    await $('.menu[role="menu"] button').click();
    expect(await waitForCalls(opened)).toEqual([{ tab: windowOf("t1", "First unread") }]);
    await expect($(".detail-modal-scrim")).not.toExist();
  });

  it("reopens the modal and shows an error card when orca_popout_open fails", async () => {
    await openThread("unread-threads", "First unread", "Body 1");
    const opened = await mock("orca_popout_open", rejects("別ウィンドウを開けませんでした: test"));
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await popOutCurrent();
    await waitForCalls(opened);
    await expect($(CARD)).toHaveText("別ウィンドウを開けませんでした: test");
    await expect($(".detail-modal-scrim")).toBeDisplayed();
    await threadLoaded();
    await expect($("#thread-subject")).toHaveText("First unread");
  });

  it("focuses existing popout window instead of opening the modal", async () => {
    await openThread("unread-threads", "First unread", "Body 1");
    await mock("orca_popout_open", "tab-1");
    await popOutCurrent();
    await waitForCalls("orca_popout_open");
    await expect($(".detail-modal-scrim")).not.toExist();

    const focused = await mock("orca_popout_focus", null);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    expect(await waitForCalls(focused)).toEqual([{ tab: `mail:${account}/t1` }]);
    await expect($(".detail-modal-scrim")).not.toExist();
  });

  const rightClick = (subject: string) =>
    browser.execute((s) => {
      const li = [...document.querySelectorAll<HTMLLIElement>("#unread-threads > li, #read-threads > li")].find((l) => l.textContent?.includes(s))!;
      return !li.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 120 }));
    }, subject);

  it("opens a menu with 別ウィンドウで開く from a right click on a row, and asks orca_popout_open with the arguments of the modal's menu", async () => {
    expect(await rightClick("First unread")).toBe(true);
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["別ウィンドウで開く"]);
    expect(await count('.menu[role="menu"] svg')).toBe(1);
    const opened = await mock("orca_popout_open", "tab-1");
    await $('.menu[role="menu"] button').click();
    expect(await waitForCalls(opened)).toEqual([{ tab: windowOf("t1", "First unread") }]);
    await expect($(".detail-modal-scrim")).not.toExist();
    expect(await count('.menu[role="menu"]')).toBe(0);
  });

  it("only focuses the window of a thread that already has one when its row is right-clicked", async () => {
    await mock("orca_popout_open", "tab-1");
    await rightClick("First unread");
    await $('.menu[role="menu"] button').click();
    await waitForCalls("orca_popout_open");

    const focused = await mock("orca_popout_focus", null);
    const opened = await mock("orca_popout_open", "tab-2");
    await rightClick("First unread");
    await $('.menu[role="menu"] button').click();
    expect(await waitForCalls(focused)).toEqual([{ tab: `mail:${account}/t1` }]);
    expect(await callsOf(opened)).toEqual([]);
    await expect($(".detail-modal-scrim")).not.toExist();
  });

  it("closes the modal of the thread and opens its window when the row is right-clicked", async () => {
    await openThread("unread-threads", "First unread", "Body 1");
    const opened = await mock("orca_popout_open", "tab-1");
    await rightClick("First unread");
    await $('.menu[role="menu"] button').click();
    expect(await waitForCalls(opened)).toEqual([{ tab: windowOf("t1", "First unread") }]);
    await expect($(".detail-modal-scrim")).not.toExist();
  });

  it("shows a failure card and opens no modal when the window of a right-clicked row cannot be made", async () => {
    const read = await mock("thread", threadDetail("First unread", "Body 1", false));
    const opened = await mock("orca_popout_open", rejects("別ウィンドウを開けませんでした: test"));
    await rightClick("First unread");
    await $('.menu[role="menu"] button').click();
    await waitForCalls(opened);
    await expect($(CARD)).toHaveText("別ウィンドウを開けませんでした: test");
    await expect($(".detail-modal-scrim")).not.toExist();
    expect(await callsOf(read)).toEqual([]);
  });

  it("handles restore and close actions from the popout window", async () => {
    await openThread("unread-threads", "First unread", "Body 1");
    await mock("orca_popout_open", "tab-1");
    await popOutCurrent();
    await waitForCalls("orca_popout_open");

    const ended = await mock("orca_popout_end", null);
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await sendPopout({ kind: "restore", tab: `mail:${account}/t1` });
    expect(await waitForCalls(ended)).toEqual([{ tab: `mail:${account}/t1` }]);
    await expect($(".detail-modal-scrim")).toBeDisplayed();
    await threadLoaded();
    await expect($("#thread-subject")).toHaveText("First unread");

    await popOutCurrent();
    await waitForCalls("orca_popout_open", 2);
    await expect($(".detail-modal-scrim")).not.toExist();
    await sendPopout({ kind: "close", tab: `mail:${account}/t1` });
    expect(await waitForCalls(ended, 2)).toEqual([{ tab: `mail:${account}/t1` }, { tab: `mail:${account}/t1` }]);
    await expect($(".detail-modal-scrim")).not.toExist();

    await openThread("unread-threads", "First unread", "Body 1");
    await expect($("#thread-subject")).toHaveText("First unread");
  });

  it("ends the window of an account that was removed before Rust answered which windows it made again (#1895)", async () => {
    await openMail({ inbox: inbox(), orca_popout_main: holds });
    await waitForCount("#unread-threads li", 2);
    await waitForCalls("orca_popout_main");
    const [ended] = await mocks({
      orca_popout_end: null,
      remove_account: null,
      inbox: { accounts: [], threads: [], needsLogin: [], failed: {}, historyIds: {} },
    });
    await $("#nav-settings").click();
    await $(`button[aria-label="${account} の接続を解除"]`).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await waitForCalls("remove_account");
    await browser.pause(300);
    expect(await callsOf(ended)).toEqual([]);
    await release("orca_popout_main", [windowOf("t1", "First unread")]);
    expect(await waitForCalls(ended)).toEqual([{ tab: `mail:${account}/t1` }]);
  });

  it("ends the mail popout window when the thread is trashed, archived, or its account is removed", async () => {
    await openThread("unread-threads", "First unread", "Body 1");
    await mock("orca_popout_open", "tab-1");
    await popOutCurrent();
    await waitForCalls("orca_popout_open");

    const ended = await mock("orca_popout_end", null);
    await mock("trash", true);
    await rowOf("unread-threads", "First unread").$(".trash-row").click();
    expect(await waitForCalls(ended)).toEqual([{ tab: `mail:${account}/t1` }]);

    await openThread("unread-threads", "Second unread", "Body 2");
    await popOutCurrent();
    await waitForCalls("orca_popout_open", 2);
    await mock("archive", true);
    await rowOf("unread-threads", "Second unread").$(".archive-row").click();
    expect(await waitForCalls(ended, 2)).toEqual([{ tab: `mail:${account}/t1` }, { tab: `mail:${account}/t2` }]);

    await openThread("read-threads", "Already read", "Body 3");
    await popOutCurrent();
    await waitForCalls("orca_popout_open", 3);

    await mock("remove_account", null);
    await mock("inbox", { accounts: [], threads: [], needsLogin: [], failed: {}, historyIds: {} });
    await $("#nav-settings").click();
    await $(`button[aria-label="${account} の接続を解除"]`).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    expect(await waitForCalls(ended, 3)).toEqual([
      { tab: `mail:${account}/t1` },
      { tab: `mail:${account}/t2` },
      { tab: `mail:${account}/t3` },
    ]);
  });
});
