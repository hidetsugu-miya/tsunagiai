import { account, boot, callsOf, claudeKeyReady, icloudAccount, icloudInbox, claudeLoggedOut, claudeReady, connection, count, holds, inbox, mock, onceId, rejects, release, rowOf, sendPopout, textsOf, threadDetail, threadLoaded, waitForCalls, waitForCount, CARDS, CARD, waitForCard, waitForLog } from "../support";
import type { HeldThread } from "../../ts/bindings/HeldThread";
import type { ThreadRefresh } from "../../ts/bindings/ThreadRefresh";

describe("thread", () => {
  beforeEach(async () => {
    await boot({ inbox: inbox() });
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

  it("makes the tab bar of the right pane a place to drag the window by, and keeps its tab buttons pressable", async () => {
    await mock("thread", threadDetail("First unread", "Hello from Alice", true));
    await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($("#mail-header")).not.toExist();
    await expect($("#back")).not.toExist();
    await expect($("#mail-tabbar")).toBeDisplayed();
    await expect($("#mail-tabbar")).toHaveAttribute("data-tauri-drag-region", "deep");
    await expect($("#mail-tabs .orca-tab-close")).not.toHaveAttribute("data-tauri-drag-region");
    await $("#mail-tabs .orca-tab-close").click();
    await expect($("#mail-side")).not.toBeDisplayed();
    await expect($("#threads")).toBeDisplayed();
  });

  it("puts the operations in a row just above the subject, lined up with it, without Slack or back", async () => {
    await mock("thread", threadDetail("First unread", "Hello from Alice", true));
    await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    const layout = await browser.execute(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const ids = (s: string) => [...document.querySelectorAll(s)].map((b) => b.id);
      const first = document.querySelector<HTMLElement>("#thread-actions > button:not([hidden])")!;
      const shown = [...document.querySelectorAll<HTMLElement>("#thread-actions > button:not([hidden])")];
      const last = shown[shown.length - 1]!;
      return {
        tabbarHeight: box("#mail-tabbar").height,
        actions: ids("#thread-actions > button:not([hidden])"),
        rowHeight: box("#thread-actions").height,
        lines: ["thread-todo", "trash"].map((id) => getComputedStyle(document.getElementById(id)!, "::before").content !== "none"),
        size: [first.getBoundingClientRect().width, first.getBoundingClientRect().height],
        icon: [first.querySelector("svg")!.getBoundingClientRect().width, first.querySelector("svg")!.getBoundingClientRect().height],
        rightOfSubject: Math.round(last.getBoundingClientRect().right - box("#thread-head").right),
        aboveSubject: box("#thread-actions").bottom <= box("#thread-head").top,
      };
    });
    expect(layout).toEqual({
      tabbarHeight: 44,
      actions: ["thread-todo", "trash", "archive"],
      rowHeight: 48,
      // The line before thread-todo is there only while the summary icon is shown.
      lines: [false, true],
      size: [34, 34],
      icon: [20, 20],
      rightOfSubject: 0,
      aboveSubject: true,
    });
  });

  it("keeps the row of operations at the top of the scrolling area, in the body's color, with a line under it, while a long mail scrolls", async () => {
    await mock("thread", threadDetail("First unread", Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n"), true));
    await mock("set_read", true);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    const tops = () =>
      browser.execute(() => ({
        row: Math.round(document.getElementById("thread-actions")!.getBoundingClientRect().top - document.getElementById("mail-pane")!.getBoundingClientRect().top),
        subject: Math.round(document.getElementById("thread-head")!.getBoundingClientRect().top),
      }));
    const before = await tops();
    expect(before.row).toBeGreaterThanOrEqual(0);
    await browser.execute(() => {
      document.getElementById("mail-pane")!.scrollTop = 600;
    });
    const after = await tops();
    expect(after.row).toBe(0);
    expect(after.subject).toBeLessThan(before.subject - 100);
    expect(await browser.execute(() => getComputedStyle(document.getElementById("thread-actions")!).backgroundColor)).toBe("rgb(255, 255, 255)");
    expect(await browser.execute(() => getComputedStyle(document.getElementById("thread-actions")!).borderBottomWidth)).toBe("1px");
    for (const id of ["#thread-todo", "#trash", "#archive"]) await expect($(id)).toBeDisplayedInViewport();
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
    await mock("thread", { ...base, messages: [html] });
    await mock("image_sender_known", [first.from]);
    const fetch = await mock("fetch_images", { [url]: shown });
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

  it("shows a spinner in place of the Todo button's icon while the task is made from the open thread", async () => {
    await mock("thread", threadDetail("Already read", "Old news", false));
    const make = await mock("todoist_task_from_mail", holds);
    await rowOf("read-threads", "Already read").$(".subject").click();
    await expect($("#thread-subject")).toHaveText("Already read");
    await threadLoaded();
    await $("#thread-todo").click();
    expect(await waitForCalls(make)).toEqual([{ account, threadId: "t3", subject: "Already read" }]);
    await expect($("#thread-todo .spin")).toExist();
    await expect($("#thread-todo svg")).not.toExist();
    await expect($("#thread-todo")).toBeDisabled();
    await release(make, true);
    await expect($("#thread-todo .spin")).not.toExist();
    await expect($("#thread-todo svg")).toExist();
    await expect($("#thread-todo")).toBeEnabled();
  });
});

// M-2: an HTML body is drawn in its frame, whose document this page reads. WebKit calls no listener inside it, so the checks read the document the way `routeLinks` does.
// M-13: a thread of an iCloud account is opened, marked read and acted on with the iCloud address as the account.
describe("thread of an iCloud account", () => {
  beforeEach(async () => {
    await boot({ inbox: icloudInbox(), icloud_accounts: [{ address: icloudAccount }] });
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
    await mock("thread", threadDetail("First unread", "Hello from Alice", true));
    await mock("set_read", true);
    const archive = await mock("archive", true);
    const trash = await mock("trash", true);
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

describe("thread HTML body", () => {
  beforeEach(async () => {
    await boot({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  // Opens a thread of one HTML message and waits until the frame has been written and the links routed.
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
  // The links of the frame's document, in order.
  const links = () =>
    browser.execute(() =>
      [...document.querySelector<HTMLIFrameElement>("#messages iframe")!.contentDocument!.querySelectorAll("a")].map((a) => ({
        href: a.getAttribute("href"),
        target: a.getAttribute("target"),
        title: a.getAttribute("title"),
        text: a.textContent,
      })),
    );
  // The computed font of the first element `selector` finds in the frame's document.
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
    // The text around the URLs stays as it was.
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
    // Only the last URL, in an ordinary paragraph, is a link; the escaped tag is text, not an element.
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
  const headerButtons = ["#thread-todo", "#trash", "#archive"];

  beforeEach(async () => {
    await boot({ inbox: inbox() });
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
    await expect($("#mail-tabs .orca-tab-close")).toBeEnabled();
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
    await expect($("#mail-tabs .orca-tab-close")).toBeEnabled();
    await $("#mail-tabs .orca-tab-close").click();
    await expect($("#mail-side")).not.toBeDisplayed();
    await expect($("#threads")).toBeDisplayed();
  });

  it("retries loading the thread when the same row is clicked again after a load failure", async () => {
    await mock("thread", rejects("Gmail に届きません"));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCard("Gmail に届きません");
    await threadLoaded();
    expect(await count("#messages article")).toBe(0);
    const retry = await mock("thread", threadDetail("First unread", "Hello after retry", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await expect($("#messages .plain")).toHaveText("Hello after retry");
    await threadLoaded();
    expect(await waitForCalls(retry)).toEqual([{ account, id: "t1" }]);
    for (const id of headerButtons) await expect($(id)).toBeEnabled();
  });

  it("retries loading the thread when the selected tab is clicked again after a load failure", async () => {
    await mock("thread", rejects("Gmail に届きません"));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCard("Gmail に届きません");
    await threadLoaded();
    expect(await count("#messages article")).toBe(0);
    const retry = await mock("thread", threadDetail("First unread", "Hello after tab retry", false));
    await $("#mail-tabs .orca-tab-btn").click();
    await expect($("#messages .plain")).toHaveText("Hello after tab retry");
    await threadLoaded();
    expect(await waitForCalls(retry)).toEqual([{ account, id: "t1" }]);
    for (const id of headerButtons) await expect($(id)).toBeEnabled();
  });

  it("closes the tab while the thread loads, and does not draw the answer that arrives later", async () => {
    const open = await mock("thread", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(open);
    await $("#mail-tabs .orca-tab-close").click();
    await expect($("#mail-side")).not.toBeDisplayed();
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
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await waitForCalls(open, 2);
    await release(open, rejects("読めません"));
    await browser.pause(300);
    await expect($("#thread-subject")).toHaveText("Second unread");
    await expect($("#messages .msg-loading")).toBeDisplayed();
    expect(await count(CARDS)).toBe(0);
    await release(open, threadDetail("Second unread", "Second body", false));
    await expect($("#messages .plain")).toHaveText("Second body");
  });

  it("keeps the Todo button disabled when the next thread arrives while the task of the earlier one is still being made", async () => {
    await mock("thread", threadDetail("First unread", "First body", false));
    const make = await mock("todoist_task_from_mail", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await $("#thread-todo").click();
    await waitForCalls(make);
    const open = await mock("thread", holds);
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await waitForCalls(open);
    await release(open, threadDetail("Second unread", "Second body", false));
    await expect($("#messages .plain")).toHaveText("Second body");
    await expect($("#thread-todo .spin")).toExist();
    await expect($("#thread-todo")).toBeDisabled();
    await release(make, true);
    await expect($("#thread-todo .spin")).not.toExist();
    await expect($("#thread-todo")).toBeEnabled();
  });

  it("stays on the screen the user moved to when the answer says the account must log in again", async () => {
    const open = await mock("thread", holds);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await waitForCalls(open);
    await $("#nav-todo").click();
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
    await $("#nav-settings").click();
    await $(`button[aria-label="${account} の接続を解除"]`).click();
    await $('[role="alertdialog"]').$("button=解除").click();
    await waitForCalls(remove);
    // The screen the user is on stays.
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
  const headerButtons = ["#thread-todo", "#trash", "#archive"];
  const held = (body: string): HeldThread => ({ stamp: 7, thread: threadDetail("First unread", body, false) });
  const answer = (unread: boolean, thread: ThreadRefresh["thread"]): ThreadRefresh => ({ unread, thread });
  // Marks the message on screen, so that a draw that replaced it can be told from one that left it.
  const markMessage = () => browser.execute(() => document.querySelector("#messages article")!.setAttribute("data-e2e", "drawn-first"));
  const markedMessages = () => count('#messages article[data-e2e="drawn-first"]');

  beforeEach(async () => {
    await boot({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  it("draws the held copy at once, with no note and the buttons enabled, and asks Gmail again", async () => {
    await mock("thread_held", held("Hello from Alice"));
    const refresh = await mock("thread_refresh", holds);
    const open = await mock("thread", rejects("held, so not asked"));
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
    await mock("thread_held", held("Hello from Alice"));
    const refresh = await mock("thread_refresh", holds);
    const setRead = await mock("set_read", true);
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
    await rowOf("unread-threads", "Second unread").$(".subject").click();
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
    await mock("thread_held", held("Hello from Alice"));
    const refresh = await mock("thread_refresh", holds);
    const archive = await mock("archive", true);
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
  // Two messages, oldest first as Gmail gives them: a plain-text one and an HTML one with a style and a script.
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

  // Opens the thread of the row with `row` as its subject, showing `detail`.
  async function open(row: "First unread" | "Second unread", detail: ReturnType<typeof quote>) {
    await mock("thread", detail);
    await rowOf("unread-threads", row).$(".subject").click();
    await expect($("#thread")).toBeDisplayed();
    await expect($("#thread-subject")).toHaveText(detail.subject);
    await threadLoaded();
  }

  beforeEach(async () => {
    await boot({ inbox: inbox(), claude_status: claudeReady });
    await waitForCount("#unread-threads li", 2);
  });

  it("hides the icon while Claude is not logged in", async () => {
    await boot({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
    await open("First unread", quote("Quote"));
    await expect($("#thread-todo")).toBeDisplayed();
    await expect(summaryButton()).not.toBeDisplayed();
  });

  it("shows the icon first in the row of operations while Claude is logged in", async () => {
    await open("First unread", quote("Quote"));
    await expect(summaryButton()).toBeDisplayed();
    await expect(summaryButton()).toHaveAttribute("aria-label", "AI 要約");
    const order = await browser.execute(() => [...document.querySelectorAll("#thread-actions > button:not([hidden])")].map((b) => b.id));
    expect(order).toEqual(["thread-summary", "thread-todo", "trash", "archive"]);
    // Three groups: the summary, Todo, and the two that take it out; a line before each of the last two.
    const lines = await browser.execute(() =>
      ["thread-summary", "thread-todo", "trash", "archive"].map((id) => getComputedStyle(document.getElementById(id)!, "::before").content !== "none"),
    );
    expect(lines).toEqual([false, true, true, false]);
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
    await boot({ inbox: inbox(), claude_status: claudeKeyReady });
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

  it("takes the card of a failure off when the tab is closed", async () => {
    await open("First unread", quote("Quote"));
    await mock("claude_summarize_mail", rejects("Claude が時間内に終わりませんでした"));
    await summaryButton().click();
    await waitForCard("Claude が時間内に終わりませんでした");
    await $("#mail-tabs .orca-tab-close").click();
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
    await $("#mail-tabs .orca-tab-close").click();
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
    await $("#mail-tabs .orca-tab-close").click();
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
    await open("Second unread", quote("Other"));
    await release(call, summary);
    await expect(card()).not.toBeDisplayed();
    await open("First unread", detail);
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
  // The editable part of the rich field (Milkdown's ProseMirror) and a toolbar button by name (M-10).
  const field = () => $("#mail-reply-body-input .ProseMirror");
  const tool = (name: string) => $(`#mail-reply-body-tools [aria-label="${name}"]`);
  const editable = () => field().getAttribute("contenteditable");
  // Types `text` in the field, once Milkdown has made it editable.
  const write = async (text: string) => {
    await browser.waitUntil(async () => (await editable()) === "true");
    await field().click();
    await browser.keys(text.split(""));
  };
  const fieldText = () => browser.execute(() => (document.querySelector("#mail-reply-body-input .ProseMirror") as HTMLElement).innerText.trim());
  const fieldIs = (text: string) => browser.waitUntil(async () => (await fieldText()) === text, { timeoutMsg: `the field never held "${text}"` });
  // Cmd+Enter (Ctrl+Enter off macOS) in the field, sent as the key event the app listens for.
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
        actionsBottom: box("thread-actions").bottom,
        replyHeight: box("mail-reply").height,
        mainHeight: box("mail-pane").height,
        bodyBottom: box("mail-reply-body").bottom,
        footTop: document.querySelector(".mail-reply-foot")!.getBoundingClientRect().top,
      };
    });

  // The field is hidden until the reply button is pressed: `shown` presses it.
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
    await boot({ inbox: inbox() });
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
    await expect($("#thread-todo")).toBeDisplayedInViewport();
    // At the end of the scroll the last message is above the field.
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
    await $("#mail-tabs .orca-tab-close").click();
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

  it("does not read the thread again, nor draw it, when the tab was closed while the reply went out", async () => {
    const open_ = await open();
    const send = await mock("send_mail", holds);
    await write("Thanks");
    await $("#mail-reply-send").click();
    await waitForCalls(send);
    await $("#mail-tabs .orca-tab-close").click();
    await expect($("#mail-side")).not.toBeDisplayed();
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
    await $("#mail-tabs .orca-tab-close").click();
    await expect($("#mail-side")).not.toBeDisplayed();
    const again = await open();
    await $("#mail-reply-cc-open").click();
    await $("#mail-reply-cc-input").setValue("dan@example.com,");
    await write("Again");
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
    await open(threadDetail("Second unread", "Second body", false), "Second unread");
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

describe("mail detail tabs and layout (M-14)", () => {
  const tabTitles = () => textsOf("#mail-tabs .orca-tab-title");
  const selectedTab = () => browser.execute(() => document.querySelector<HTMLElement>('#mail-tabs .orca-tab-btn[aria-selected="true"] .orca-tab-title')?.textContent ?? null);
  const field = () => $("#mail-reply-body-input .ProseMirror");
  const fieldText = () => browser.execute(() => (document.querySelector("#mail-reply-body-input .ProseMirror") as HTMLElement).innerText.trim());
  const write = async (text: string) => {
    await browser.waitUntil(async () => (await field().getAttribute("contenteditable")) === "true");
    await field().click();
    await browser.keys(text.split(""));
  };

  beforeEach(async () => {
    await boot({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
  });

  it("opens tabs without duplicates, switches between them, and selects after -> before -> none on close", async () => {
    await expect($("#mail-side")).not.toBeDisplayed();
    await expect($("#mail-screen")).toHaveElementClass("side-off");

    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($("#mail-side")).toBeDisplayed();
    await expect($("#mail-screen")).not.toHaveElementClass("side-off");
    expect(await tabTitles()).toEqual(["First unread"]);
    expect(await selectedTab()).toBe("First unread");

    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["First unread", "Second unread"]);
    expect(await selectedTab()).toBe("Second unread");

    await mock("thread", threadDetail("Already read", "Body 3", false));
    await rowOf("read-threads", "Already read").$(".subject").click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["First unread", "Second unread", "Already read"]);
    expect(await selectedTab()).toBe("Already read");

    // Clicking an already-open thread selects its existing tab without creating a duplicate.
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["First unread", "Second unread", "Already read"]);
    expect(await selectedTab()).toBe("First unread");

    // Closing the first (selected) tab selects the next tab ("Second unread").
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await (await $$("#mail-tabs .orca-tab-close"))[0].click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["Second unread", "Already read"]);
    expect(await selectedTab()).toBe("Second unread");
    await expect($("#messages .plain")).toHaveText("Body 2");

    // Select the last tab ("Already read"), then close it -> selects previous ("Second unread").
    await mock("thread", threadDetail("Already read", "Body 3", false));
    await (await $$("#mail-tabs .orca-tab-btn"))[1].click();
    await threadLoaded();
    expect(await selectedTab()).toBe("Already read");
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await (await $$("#mail-tabs .orca-tab-close"))[1].click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["Second unread"]);
    expect(await selectedTab()).toBe("Second unread");

    // Closing the last tab hides the right pane and returns to full width.
    await $("#mail-tabs .orca-tab-close").click();
    await expect($("#mail-side")).not.toBeDisplayed();
    await expect($("#mail-split")).not.toBeDisplayed();
    await expect($("#mail-screen")).toHaveElementClass("side-off");
    expect(await tabTitles()).toEqual([]);
  });

  it("closes the tab and selects its neighbor when a thread is archived or trashed from actions or a list row", async () => {
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["First unread", "Second unread"]);

    // Archive selected tab ("Second unread") from #thread-actions -> selects "First unread".
    await mock("archive", true);
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await $("#archive").click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["First unread"]);
    expect(await selectedTab()).toBe("First unread");

    // Trash remaining tab from the list row hover button -> closes last tab.
    await mock("trash", true);
    await rowOf("unread-threads", "First unread").$(".trash-row").click();
    await expect($("#mail-side")).not.toBeDisplayed();
    expect(await tabTitles()).toEqual([]);
  });

  it("switches inbox rows to two lines with .tabbed and .selected while tabs are open, and back to one line when all close", async () => {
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

    // 0 tabs: 1-line row, neither tabbed nor selected.
    expect(await rowLayout()).toEqual({ twoLines: false, tabbed: false, selected: false });

    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    expect(await rowLayout()).toEqual({ twoLines: true, tabbed: true, selected: true });

    // Opening a second tab keeps the first row .tabbed (bold) but moves .selected to the second row.
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await threadLoaded();
    expect(await rowLayout()).toEqual({ twoLines: true, tabbed: true, selected: false });
    expect(await rowOf("unread-threads", "Second unread").getAttribute("class")).toContain("selected");

    // Closing both tabs returns rows to 1-line display.
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await (await $$("#mail-tabs .orca-tab-close"))[1].click();
    await threadLoaded();
    await $("#mail-tabs .orca-tab-close").click();
    await expect($("#mail-side")).not.toBeDisplayed();
    expect(await rowLayout()).toEqual({ twoLines: false, tabbed: false, selected: false });
  });

  it("keeps reply mode, recipients, body and attachments per tab across tab switches, and discards them on close or 破棄", async () => {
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

    // Open second tab: its reply field starts hidden.
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await threadLoaded();
    await expect($("#mail-reply")).not.toBeDisplayed();
    await $("#mail-reply-open").click();
    await write("Draft two");

    // Switch back to first tab: mode, Bcc, body, and attachment are all restored.
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await (await $$("#mail-tabs .orca-tab-btn"))[0].click();
    await threadLoaded();
    await expect($("#mail-reply")).toBeDisplayed();
    expect(await browser.execute(() => (document.getElementById("mail-reply-mode") as HTMLSelectElement).value)).toBe("all");
    expect(await textsOf("#mail-reply-bcc-field .mail-reply-chip > span")).toEqual(["bcc1@example.com"]);
    await browser.waitUntil(async () => (await fieldText()) === "Draft one");
    expect(await textsOf("#mail-reply-attach .mail-attach-chip > span:first-child")).toEqual(["a.pdf"]);

    // Switch back to second tab: "Draft two" and no attachments.
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await (await $$("#mail-tabs .orca-tab-btn"))[1].click();
    await threadLoaded();
    await expect($("#mail-reply")).toBeDisplayed();
    await browser.waitUntil(async () => (await fieldText()) === "Draft two");
    expect(await textsOf("#mail-reply-attach .mail-attach-chip > span:first-child")).toEqual([]);

    // Closing the first tab discards its draft; reopening starts fresh.
    await (await $$("#mail-tabs .orca-tab-close"))[0].click();
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await expect($("#mail-reply")).not.toBeDisplayed();
  });

  it("uses 55% initial width (35%-65%), places detail below in a narrow window, and restores tabs after new-mail compose", async () => {
    const initial = await browser.getWindowSize();
    try {
      await browser.setWindowSize(1200, 800);
      await mock("thread", threadDetail("First unread", "Body 1", false));
      await rowOf("unread-threads", "First unread").$(".subject").click();
      await threadLoaded();
      await expect($("#mail-split")).toHaveAttribute("aria-label", "詳細の幅");
      await expect($("#mail-split")).toHaveAttribute("aria-valuemin", "35");
      await expect($("#mail-split")).toHaveAttribute("aria-valuemax", "65");
      await expect($("#mail-split")).toHaveAttribute("aria-valuenow", "55");
      await expect($("#mail-screen")).not.toHaveElementClass("below");

      // Narrow window where list column would be < 440px at initial width (55%) -> below layout.
      await browser.setWindowSize(1000, 800);
      await browser.waitUntil(() => browser.execute(() => document.getElementById("mail-screen")!.classList.contains("below")));
      await expect($("#mail-split")).toHaveAttribute("aria-label", "詳細の高さ");
      const stacked = await browser.execute(() => document.getElementById("mail-side")!.getBoundingClientRect().top >= document.getElementById("mail-col")!.getBoundingClientRect().bottom - 2);
      expect(stacked).toBe(true);

      // Opening new-mail clears below and shows Claude pane; returning restores the open mail tab.
      await $("#mail-compose").click();
      await expect($("#new-mail")).toBeDisplayed();
      await expect($("#mail-claude")).toBeDisplayed();
      await expect($("#mail-tabbar")).not.toBeDisplayed();
      await expect($("#mail-screen")).not.toHaveElementClass("below");

      await $("#new-mail-back").click();
      await expect($("#mail-tabbar")).toBeDisplayed();
      await expect($("#thread-subject")).toHaveText("First unread");
      await expect($("#mail-screen")).toHaveElementClass("below");
    } finally {
      await browser.setWindowSize(initial.width, initial.height);
    }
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
  const tabTitles = () => textsOf("#mail-tabs .orca-tab-title");
  const selectedTitle = () => browser.execute(() => document.querySelector('#mail-tabs .orca-tab-btn[aria-selected="true"] .orca-tab-title')?.textContent ?? null);
  const rightClickTab = (key: string) =>
    browser.execute((id, k) => {
      if (!window.__e2e_once__(id)) return;
      const el = document.querySelector<HTMLElement>(`#mail-tabs [data-tab="${CSS.escape(k)}"]`);
      el?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    }, onceId(), key);

  async function openTwoTabs() {
    await boot({ inbox: inbox() });
    await waitForCount("#unread-threads li", 2);
    await mock("set_read", true);
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await rowOf("unread-threads", "Second unread").$(".subject").click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["First unread", "Second unread"]);
  }

  async function popOutTab(key: string) {
    await rightClickTab(key);
    await $('.menu[role="menu"] button').click();
  }

  it("opens context menu on right-click, calls orca_popout_open, removes the tab, and selects neighbor", async () => {
    await openTwoTabs();
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await (await $$("#mail-tabs .orca-tab-btn"))[0].click();
    await threadLoaded();
    expect(await selectedTitle()).toBe("First unread");

    await rightClickTab(`${account}/t1`);
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["別ウィンドウで開く"]);
    expect(await count('.menu[role="menu"] svg')).toBe(1);

    const opened = await mock("orca_popout_open", "tab-1");
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await $('.menu[role="menu"] button').click();
    expect(await waitForCalls(opened)).toEqual([{ tab: windowOf("t1", "First unread") }]);
    expect(await tabTitles()).toEqual(["Second unread"]);
    expect(await selectedTitle()).toBe("Second unread");
  });

  it("restores the tab at the end and shows an error card when orca_popout_open fails", async () => {
    await openTwoTabs();
    const opened = await mock("orca_popout_open", rejects("別ウィンドウを開けませんでした: test"));
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await popOutTab(`${account}/t1`);
    await waitForCalls(opened);
    await expect($(CARD)).toHaveText("別ウィンドウを開けませんでした: test");
    expect(await tabTitles()).toEqual(["Second unread", "First unread"]);
    expect(await selectedTitle()).toBe("First unread");
  });

  it("focuses existing popout window instead of opening a duplicate tab", async () => {
    await openTwoTabs();
    await mock("orca_popout_open", "tab-1");
    await popOutTab(`${account}/t1`);
    await waitForCalls("orca_popout_open");

    const focused = await mock("orca_popout_focus", null);
    await rowOf("unread-threads", "First unread").$(".subject").click();
    expect(await waitForCalls(focused)).toEqual([{ tab: `mail:${account}/t1` }]);
    expect(await tabTitles()).toEqual(["Second unread"]);

    // Unread pane also focuses the popout without creating a duplicate tab.
    await $("#footer-bell").click();
    await expect($("#unread-pane")).toBeDisplayed();
    await (await $$("#unread-pane-list li[data-kind='mail']"))[0].click();
    expect(await waitForCalls(focused, 2)).toEqual([{ tab: `mail:${account}/t1` }, { tab: `mail:${account}/t1` }]);
    expect(await tabTitles()).toEqual(["Second unread"]);
  });

  it("handles restore and close actions from the popout window", async () => {
    await openTwoTabs();
    await mock("orca_popout_open", "tab-1");
    await popOutTab(`${account}/t1`);
    await waitForCalls("orca_popout_open");

    const ended = await mock("orca_popout_end", null);
    await mock("thread", threadDetail("First unread", "Body 1", false));
    await sendPopout({ kind: "restore", tab: `mail:${account}/t1` });
    expect(await waitForCalls(ended)).toEqual([{ tab: `mail:${account}/t1` }]);
    await threadLoaded();
    expect(await tabTitles()).toEqual(["Second unread", "First unread"]);
    expect(await selectedTitle()).toBe("First unread");

    // Pop out again and close via red button: ends window and leaves no tab, then row click opens a tab again.
    await mock("thread", threadDetail("Second unread", "Body 2", false));
    await popOutTab(`${account}/t1`);
    await waitForCalls("orca_popout_open", 2);
    await threadLoaded();
    await sendPopout({ kind: "close", tab: `mail:${account}/t1` });
    expect(await waitForCalls(ended, 2)).toEqual([{ tab: `mail:${account}/t1` }, { tab: `mail:${account}/t1` }]);
    expect(await tabTitles()).toEqual(["Second unread"]);

    await mock("thread", threadDetail("First unread", "Body 1", false));
    await rowOf("unread-threads", "First unread").$(".subject").click();
    await threadLoaded();
    expect(await tabTitles()).toEqual(["Second unread", "First unread"]);
  });

  it("ends the window of an account that was removed before Rust answered which windows it made again (#1895)", async () => {
    await boot({ inbox: inbox(), orca_popout_main: holds });
    await waitForCount("#unread-threads li", 2);
    await waitForCalls("orca_popout_main");
    const ended = await mock("orca_popout_end", null);
    await mock("remove_account", null);
    await mock("inbox", { accounts: [], threads: [], needsLogin: [], failed: {}, historyIds: {} });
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
    await openTwoTabs();
    await mock("orca_popout_open", "tab-1");
    await popOutTab(`${account}/t1`);
    await waitForCalls("orca_popout_open");

    // Trash from inbox row ends the popout window.
    const ended = await mock("orca_popout_end", null);
    await mock("trash", true);
    await rowOf("unread-threads", "First unread").$(".trash-row").click();
    expect(await waitForCalls(ended)).toEqual([{ tab: `mail:${account}/t1` }]);

    // Archive from inbox row ends the popout window.
    await popOutTab(`${account}/t2`);
    await waitForCalls("orca_popout_open", 2);
    await mock("archive", true);
    await rowOf("unread-threads", "Second unread").$(".archive-row").click();
    expect(await waitForCalls(ended, 2)).toEqual([{ tab: `mail:${account}/t1` }, { tab: `mail:${account}/t2` }]);

    // Account removal ends any mail popout window of that account.
    await mock("thread", threadDetail("Already read", "Body 3", false));
    await rowOf("read-threads", "Already read").$(".subject").click();
    await threadLoaded();
    await popOutTab(`${account}/t3`);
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
