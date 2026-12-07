import type { EventNotice } from "../../ts/bindings/EventNotice";
import type { Week } from "../../ts/bindings/Week";
import { boot, callsOf, count, inbox, isoDate, meetUrl, mock, openMail, rfc, textsOf, timers, waitForCalls, waitForText, weekOfToday } from "../support";

const TICK = 150;
const READ = TICK * 5;
const COUNT = "#nav-calendar .nav-count";
const NOTICE = "#error-cards .event-card";
const LEFT = "#left-calendar-cards .left-item-card";

function week(): Week {
  const w = weekOfToday();
  const today = isoDate(new Date());
  w.timed = w.timed.map((t, i) => ({ ...t, eventId: `e${i}`, calendarId: "c1", start: rfc(today, "10:00"), end: rfc(today, "11:00") }));
  return w;
}

const notice = (summary: string, over: Partial<EventNotice> = {}): EventNotice => ({
  event: week().timed.find((t) => t.summary === summary)!,
  minutes: 5,
  started: false,
  stage: 5,
  ...over,
});

const start = (answer: EventNotice[], extra: Record<string, unknown> = {}) => boot({ inbox: inbox(), calendar_week: week(), calendar_notices: answer, ...timers({ calendarNotice: TICK }), ...extra });

// The buttons of the pane are pressed by script: the pane's own buttons are not the thing under test, and a part that :hover shows cannot be reached by a pointer here (e2e.md).
const pressList = (id: string) => browser.execute((i) => document.getElementById(i)!.click(), id);
const listClosed = () => browser.execute(() => document.body.classList.contains("list-closed"));
const closeList = () =>
  browser.waitUntil(async () => {
    if (!(await listClosed())) await pressList("orca-list-toggle");
    return listClosed();
  });
const openList = () =>
  browser.waitUntil(async () => {
    if (await listClosed()) await pressList("orca-ptab-list-toggle");
    return !(await listClosed());
  });

// With the left pane closed the notice is the card at the bottom right.
const startClosed = async (answer: EventNotice[], extra: Record<string, unknown> = {}) => {
  await start(answer, extra);
  await closeList();
};

const pressHidden = (selector: string) => browser.execute((q) => document.querySelector<HTMLElement>(q)!.click(), selector);

const tick = () => browser.pause(TICK * 1.2);

// `new Date()` stays real, so the day the week was read on does not change.
const freezeNow = (at: number) =>
  browser.execute((t) => {
    Date.now = () => t;
  }, at);

const readsOf = async (date: string) => ((await callsOf("calendar_week")) as { date: string }[]).filter((r) => r.date === date);

describe("calendar: notice of an event before it starts, with the left pane closed", () => {
  it("reads the week of today in the background and asks Rust about its timed events with the time", async () => {
    await start([]);
    const [read] = (await waitForCalls("calendar_week")) as { date: string; firstDay: number; refresh: boolean }[];
    expect(read).toEqual({ date: isoDate(new Date()), firstDay: 0, refresh: false });
    const [ask] = (await waitForCalls("calendar_notices")) as { events: unknown[]; nowMs: number }[];
    expect(ask.events).toEqual(week().timed);
    expect(Math.abs(ask.nowMs - Date.now())).toBeLessThan(60_000);
    await expect($(COUNT)).not.toBeDisplayed();
  });

  it("shows the number on the calendar button and a card at the bottom right, on a screen that is not the calendar", async () => {
    await startClosed([notice("Team sync")]);
    await expect($(COUNT)).toHaveText("1");
    await expect($("#nav-calendar")).toHaveAttribute("aria-label", "カレンダー（予定 1 件）");
    await expect($(`${NOTICE} .event-card-when`)).toHaveText("5 分後 · 10:00–11:00");
    await expect($(`${NOTICE} .event-card-title`)).toHaveText("Team sync");
    expect(await textsOf(`${NOTICE} .event-card-actions .text-btn`)).toEqual(["参加", "予定を開く"]);
    await expect($(`${NOTICE} .error-card-close`)).toHaveAttribute("aria-label", "閉じる");
    await expect($(`${NOTICE} .event-card-join`)).toHaveAttribute("href", meetUrl);
    const bar = await browser.execute(() => getComputedStyle(document.querySelector("#error-cards .event-card")!).borderLeftColor);
    expect(bar).toBe("rgb(26, 115, 232)");
    const place = await browser.execute(() => {
      const card = document.querySelector("#error-cards .event-card")!.getBoundingClientRect();
      return { right: window.innerWidth - card.right, belowMiddle: card.top > window.innerHeight / 2 };
    });
    expect(place).toEqual({ right: 16, belowMiddle: true });
  });

  it("has no 「参加」 for an event with no Meet link, and counts every card", async () => {
    await startClosed([notice("Team sync"), notice("Maybe lunch", { minutes: 2 })]);
    await expect($(COUNT)).toHaveText("2");
    await expect($("#nav-calendar")).toHaveAttribute("aria-label", "カレンダー（予定 2 件）");
    await browser.waitUntil(async () => (await count(NOTICE)) === 2);
    expect(await textsOf(`${NOTICE} .event-card-join`)).toEqual(["参加"]);
    expect(await textsOf(`${NOTICE} .event-card-title`)).toEqual(["Maybe lunch", "Team sync"]);
  });

  it("draws the minutes again with the clock, and takes a card off when Rust no longer answers it", async () => {
    await startClosed([notice("Team sync")]);
    await expect($(`${NOTICE} .event-card-when`)).toHaveText("5 分後 · 10:00–11:00");
    await mock("calendar_notices", [notice("Team sync", { minutes: 1, stage: 1 })]);
    await browser.waitUntil(async () => (await textsOf(`${NOTICE} .event-card-when`))[0] === "1 分後 · 10:00–11:00", { timeoutMsg: "the minutes were not drawn again" });
    await mock("calendar_notices", [notice("Team sync", { minutes: 3, started: true, stage: 1 })]);
    await browser.waitUntil(async () => (await textsOf(`${NOTICE} .event-card-when`))[0] === "開始から 3 分 · 10:00–11:00");
    await mock("calendar_notices", [notice("Team sync", { minutes: 0, started: true, stage: 1 })]);
    await browser.waitUntil(async () => (await textsOf(`${NOTICE} .event-card-when`))[0] === "開始 · 10:00–11:00");
    expect(await count(NOTICE)).toBe(1);
    await mock("calendar_notices", []);
    await browser.waitUntil(async () => (await count(NOTICE)) === 0, { timeoutMsg: "the card stayed" });
    await expect($(COUNT)).not.toBeDisplayed();
    await expect($("#nav-calendar")).toHaveAttribute("aria-label", "カレンダー");
  });

  it("shows the card again at 1 minute before start after closing at 5 minutes, and keeps it off once closed at 1 minute", async () => {
    await startClosed([notice("Team sync")]);
    await expect($(COUNT)).toHaveText("1");
    await $(`${NOTICE} .error-card-close`).click();
    await expect($(NOTICE)).not.toExist();
    await expect($(COUNT)).not.toBeDisplayed();
    await mock("calendar_notices", [notice("Team sync", { minutes: 4, stage: 5 })]);
    await tick();
    await tick();
    expect(await count(NOTICE)).toBe(0);
    await expect($(COUNT)).not.toBeDisplayed();
    await mock("calendar_notices", [notice("Team sync", { minutes: 1, stage: 1 })]);
    await browser.waitUntil(async () => (await count(NOTICE)) === 1, { timeoutMsg: "the card did not appear again at 1 minute" });
    await expect($(`${NOTICE} .event-card-when`)).toHaveText("1 分後 · 10:00–11:00");
    await expect($(COUNT)).toHaveText("1");
    await $(`${NOTICE} .error-card-close`).click();
    await expect($(NOTICE)).not.toExist();
    await expect($(COUNT)).not.toBeDisplayed();
    await mock("calendar_notices", [notice("Team sync", { minutes: 0, started: true, stage: 1 })]);
    await tick();
    await mock("calendar_notices", [notice("Team sync", { minutes: 3, started: true, stage: 1 })]);
    await tick();
    expect(await count(NOTICE)).toBe(0);
    await expect($(COUNT)).not.toBeDisplayed();
  });

  it("takes the card off for good with the close button, which opens nothing", async () => {
    await startClosed([notice("Team sync")]);
    await expect($(COUNT)).toHaveText("1");
    await $(`${NOTICE} .error-card-close`).click();
    await expect($(NOTICE)).not.toExist();
    await expect($(COUNT)).not.toBeDisplayed();
    await expect($("#calendar")).not.toBeDisplayed();
    await tick();
    await tick();
    expect(await count(NOTICE)).toBe(0);
    await expect($(COUNT)).not.toBeDisplayed();
  });

  it("takes the card off for good with 「参加」, which is the link to the meeting", async () => {
    await startClosed([notice("Team sync")]);
    await expect($(COUNT)).toHaveText("1");
    await browser.execute(() => document.addEventListener("click", (e) => (e.target as Element).closest("a")?.addEventListener("click", (c) => c.preventDefault(), { once: true }), true));
    await $(`${NOTICE} .event-card-join`).click();
    await expect($(NOTICE)).not.toExist();
    await expect($(COUNT)).not.toBeDisplayed();
    await tick();
    await tick();
    expect(await count(NOTICE)).toBe(0);
  });

  it("opens the week of today and the detail of the event with 「予定を開く」, and takes the card off for good", async () => {
    await startClosed([notice("Team sync"), notice("Maybe lunch")]);
    await browser.waitUntil(async () => (await count(NOTICE)) === 2);
    const card = await $$(NOTICE).find(async (c) => (await c.$(".event-card-title").getText()) === "Team sync");
    await card!.$(".text-btn=予定を開く").click();
    await expect($("#calendar")).toBeDisplayed();
    await expect($(".cal-pop h2")).toHaveText("Team sync");
    await expect($(".cal-pop .meet-join")).toHaveAttribute("href", meetUrl);
    expect(await textsOf(`${NOTICE} .event-card-title`)).toEqual(["Maybe lunch"]);
    await expect($(COUNT)).toHaveText("1");
    await tick();
    await tick();
    expect(await textsOf(`${NOTICE} .event-card-title`)).toEqual(["Maybe lunch"]);
    const reads = (await callsOf("calendar_week")) as { date: string }[];
    expect(reads.some((r) => r.date === isoDate(new Date()))).toBe(true);
  });

  it("opens the detail with 「予定を開く」 on a calendar that was shown before, from another screen and on the calendar itself", async () => {
    await start([notice("Team sync")]);
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await $("#nav-mail").click();
    await expect($("#calendar")).not.toBeDisplayed();
    await closeList();
    await $(NOTICE).$(".text-btn=予定を開く").click();
    await expect($("#calendar")).toBeDisplayed();
    await expect($(".cal-pop h2")).toHaveText("Team sync");
    await expect($(NOTICE)).not.toExist();
    await mock("calendar_notices", [notice("Maybe lunch")]);
    await $('.cal-pop .icon-btn[aria-label="閉じる"]').click();
    await expect($(".cal-pop")).not.toExist();
    await $(NOTICE).$(".text-btn=予定を開く").waitForExist();
    await $(NOTICE).$(".text-btn=予定を開く").click();
    await expect($(".cal-pop h2")).toHaveText("Maybe lunch");
  });

  it("reads the week after too, only while 5 minutes ahead is in it", async () => {
    await start([]);
    await waitForCalls("calendar_notices");
    const [y, m, d] = week().weekStart.split("-").map(Number);
    const next = isoDate(new Date(y, m - 1, d + 7));
    await freezeNow(new Date(y, m - 1, d + 3, 12, 0).getTime());
    await tick();
    await tick();
    expect(await readsOf(next)).toEqual([]);
    await mock("calendar_week", week());
    await freezeNow(new Date(y, m - 1, d + 6, 23, 56).getTime());
    await browser.waitUntil(async () => (await readsOf(next)).length > 0, { timeoutMsg: "the week after was not read" });
    expect(await readsOf(next)).toEqual([{ date: next, firstDay: 0, refresh: false }]);
    await browser.waitUntil(async () => ((await callsOf("calendar_notices")) as { events: unknown[] }[]).some((a) => a.events.length === week().timed.length * 2), { timeoutMsg: "both weeks were not asked about" });
  });

  it("stops reading the week while the window is hidden, goes on drawing, and reads again when it is shown", async () => {
    await startClosed([notice("Team sync")]);
    await waitForCalls("calendar_week");
    await browser.execute(() => {
      Object.defineProperty(document, "hidden", { get: () => true, configurable: true });
    });
    await freezeNow(Date.now() + 10 * 60_000);
    const asks = (await callsOf("calendar_notices")).length;
    const reads = (await callsOf("calendar_week")).length;
    await tick();
    await tick();
    expect((await callsOf("calendar_notices")).length).toBeGreaterThan(asks);
    expect((await callsOf("calendar_week")).length).toBe(reads);
    await browser.execute(() => {
      Object.defineProperty(document, "hidden", { get: () => false, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await browser.waitUntil(async () => (await callsOf("calendar_week")).length > reads, { timeoutMsg: "the week was not read when the window came back" });
  });

  it("does not read the week of today again while the calendar screen holds it", async () => {
    await start([]);
    await waitForCalls("calendar_week");
    const today = isoDate(new Date());
    // Long enough after the read at the start that, without the calendar's own week, the next read would be due 200 ms after the clock below.
    await browser.pause(300);
    const at = Date.now();
    await freezeNow(at);
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    expect(await readsOf(today)).toHaveLength(2);
    await freezeNow(at + READ - 200);
    await tick();
    await tick();
    expect(await readsOf(today)).toHaveLength(2);
  });

  it("asks about the notices when the accounts change, and not at every load of the inbox", async () => {
    await openMail({ inbox: inbox(), calendar_week: week(), calendar_notices: [notice("Team sync")], sync: { kind: "needsLogin" } });
    await waitForCalls("calendar_notices");
    await waitForCalls("inbox", 2);
    await browser.pause(300);
    expect(await callsOf("calendar_notices")).toHaveLength(1);
  });

  it("plays the notice sound once for a new 5-minute card and once for a 1-minute card, not on redraws or started events", async () => {
    await startClosed([notice("Team sync", { minutes: 5, stage: 5 })]);
    await expect($(`${NOTICE} .event-card-when`)).toHaveText("5 分後 · 10:00–11:00");
    await waitForCalls("calendar_notice_sound", 1);
    expect(await callsOf("calendar_notice_sound")).toHaveLength(1);
    await mock("calendar_notices", [notice("Team sync", { minutes: 4, stage: 5 })]);
    await browser.waitUntil(async () => (await textsOf(`${NOTICE} .event-card-when`))[0] === "4 分後 · 10:00–11:00");
    await tick();
    expect(await callsOf("calendar_notice_sound")).toHaveLength(1);
    await mock("calendar_notices", [notice("Team sync", { minutes: 1, stage: 1 })]);
    await browser.waitUntil(async () => (await textsOf(`${NOTICE} .event-card-when`))[0] === "1 分後 · 10:00–11:00");
    await waitForCalls("calendar_notice_sound", 2);
    expect(await callsOf("calendar_notice_sound")).toHaveLength(2);
    await mock("calendar_notices", [notice("Team sync", { minutes: 2, started: true, stage: 1 })]);
    await browser.waitUntil(async () => (await textsOf(`${NOTICE} .event-card-when`))[0] === "開始から 2 分 · 10:00–11:00");
    await mock("calendar_notices", [notice("Team sync", { minutes: 2, started: true, stage: 1 }), notice("Maybe lunch", { minutes: 3, started: true, stage: 1 })]);
    await browser.waitUntil(async () => (await count(NOTICE)) === 2);
    await tick();
    expect(await callsOf("calendar_notice_sound")).toHaveLength(2);
  });

  it("does not show a card for a notice already recorded in calendar_notices_pressed", async () => {
    const team = notice("Team sync");
    const teamKey = `${team.event.account}\n${team.event.calendarId}\n${team.event.eventId}\n${team.event.start}\n${team.stage}`;
    await startClosed([team, notice("Maybe lunch")], { calendar_notices_pressed: [teamKey] });
    await waitForCalls("calendar_notices_pressed");
    await expect($(COUNT)).toHaveText("1");
    expect(await textsOf(`${NOTICE} .event-card-title`)).toEqual(["Maybe lunch"]);
  });

  it("saves the key and end time with calendar_notice_press when a card is pressed", async () => {
    const team = notice("Team sync");
    const teamKey = `${team.event.account}\n${team.event.calendarId}\n${team.event.eventId}\n${team.event.start}\n${team.stage}`;
    await startClosed([team]);
    await expect($(COUNT)).toHaveText("1");
    await $(`${NOTICE} .error-card-close`).click();
    await expect($(NOTICE)).not.toExist();
    const calls = (await waitForCalls("calendar_notice_press")) as { key: string; end: string }[];
    expect(calls).toEqual([{ key: teamKey, end: team.event.end }]);
  });

  it("reads nothing while no account is left", async () => {
    await boot({ inbox: { ...inbox(), accounts: [], threads: [] }, calendar_week: week(), calendar_notices: [notice("Team sync")], ...timers({ calendarNotice: TICK }) });
    await tick();
    await tick();
    expect(await callsOf("calendar_week")).toEqual([]);
    expect(await callsOf("calendar_notices")).toEqual([]);
    expect(await count(NOTICE)).toBe(0);
    await expect($(COUNT)).not.toBeDisplayed();
  });
});

describe("calendar: notice of an event in the left pane (C-8)", () => {
  it("draws the card under the calendar button, opens the section, and draws nothing at the bottom right", async () => {
    await start([notice("Team sync")]);
    await expect($(LEFT)).toBeDisplayed();
    await expect($('[data-screen="calendar"] .feat-fold')).toHaveAttribute("aria-expanded", "true");
    await expect($(COUNT)).toHaveText("1");
    expect(await count(NOTICE)).toBe(0);
    await expect($(`${LEFT} .left-item-title`)).toHaveText("Team sync");
    await expect($(`${LEFT} .left-item-date`)).toHaveText("5 分後");
    await expect($(`${LEFT} .left-item-sub`)).toHaveText("10:00–11:00");
    const look = await browser.execute(() => {
      const card = document.querySelector("#left-calendar-cards .left-item-card")!;
      const style = getComputedStyle(card);
      return { frame: [style.borderTopWidth, style.borderLeftWidth, style.borderBottomWidth], ground: style.backgroundColor, shadow: style.boxShadow, radius: style.borderRadius, time: getComputedStyle(card.querySelector(".left-item-date")!).color };
    });
    expect(look).toEqual({ frame: ["0px", "0px", "1px"], ground: "rgba(0, 0, 0, 0)", shadow: "none", radius: "0px", time: "rgb(26, 115, 232)" });
  });

  it("draws the minutes again with the clock, and takes the card off when Rust no longer answers it", async () => {
    await start([notice("Team sync")]);
    await expect($(`${LEFT} .left-item-date`)).toHaveText("5 分後");
    await mock("calendar_notices", [notice("Team sync", { minutes: 3, started: true, stage: 1 })]);
    await browser.waitUntil(async () => (await textsOf(`${LEFT} .left-item-date`))[0] === "開始から 3 分", { timeoutMsg: "the minutes were not drawn again" });
    expect(await count(LEFT)).toBe(1);
    await mock("calendar_notices", []);
    await browser.waitUntil(async () => (await count(LEFT)) === 0, { timeoutMsg: "the card stayed" });
    await expect($(COUNT)).not.toBeDisplayed();
  });

  it("has 「参加」 only for an event with a Meet link", async () => {
    await start([notice("Team sync"), notice("Maybe lunch", { minutes: 2 })]);
    await browser.waitUntil(async () => (await count(LEFT)) === 2);
    expect(await textsOf(`${LEFT} .event-notice-join`)).toEqual(["参加"]);
    await expect($(`${LEFT} .event-notice-join`)).toHaveAttribute("href", meetUrl);
    expect(await textsOf(`${LEFT} .left-item-title`)).toEqual(["Maybe lunch", "Team sync"]);
  });

  it("takes the card off for good with 「参加」, which is the link to the meeting", async () => {
    await start([notice("Team sync")]);
    await expect($(COUNT)).toHaveText("1");
    await browser.execute(() => document.addEventListener("click", (e) => (e.target as Element).closest("a")?.addEventListener("click", (c) => c.preventDefault(), { once: true }), true));
    await $(`${LEFT} .event-notice-join`).click();
    await expect($(LEFT)).not.toExist();
    await expect($(COUNT)).not.toBeDisplayed();
    expect(await waitForCalls("calendar_notice_press")).toHaveLength(1);
  });

  it("opens the week of today and the detail of the event when the card is pressed, and takes it off for good", async () => {
    await start([notice("Team sync"), notice("Maybe lunch")]);
    await browser.waitUntil(async () => (await count(LEFT)) === 2);
    const card = await $$(LEFT).find(async (c) => (await c.$(".left-item-title").getText()) === "Team sync");
    await card!.$(".left-item-open").click();
    await expect($("#calendar")).toBeDisplayed();
    await expect($(".cal-pop h2")).toHaveText("Team sync");
    expect(await textsOf(`${LEFT} .left-item-title`)).toEqual(["Maybe lunch"]);
    await expect($(COUNT)).toHaveText("1");
    await tick();
    await tick();
    expect(await textsOf(`${LEFT} .left-item-title`)).toEqual(["Maybe lunch"]);
    expect(await count(NOTICE)).toBe(0);
  });

  it("takes the card off for good with the close button, which opens nothing, and saves the key and the end time", async () => {
    const team = notice("Team sync");
    await start([team]);
    await expect($(COUNT)).toHaveText("1");
    await pressHidden(`${LEFT} .event-notice-close`);
    await expect($(LEFT)).not.toExist();
    await expect($(COUNT)).not.toBeDisplayed();
    await expect($("#calendar")).not.toBeDisplayed();
    const calls = (await waitForCalls("calendar_notice_press")) as { key: string; end: string }[];
    expect(calls).toEqual([{ key: `${team.event.account}\n${team.event.calendarId}\n${team.event.eventId}\n${team.event.start}\n${team.stage}`, end: team.event.end }]);
    await tick();
    await tick();
    expect(await count(LEFT)).toBe(0);
  });

  it("keeps the close button, which the pane shows when the card is pointed at, out of the way until then", async () => {
    await start([notice("Team sync")]);
    await expect($(LEFT)).toBeDisplayed();
    const hidden = await browser.execute(() => getComputedStyle(document.querySelector("#left-calendar-cards .left-item-actions")!).visibility);
    expect(hidden).toBe("hidden");
  });

  it("plays the notice sound once for a new card, also when the pane is closed and opened again", async () => {
    await start([notice("Team sync")]);
    await expect($(LEFT)).toBeDisplayed();
    await waitForCalls("calendar_notice_sound", 1);
    await closeList();
    await openList();
    await expect($(LEFT)).toBeDisplayed();
    await tick();
    expect(await callsOf("calendar_notice_sound")).toHaveLength(1);
  });

  it("moves the cards to the bottom right when the pane is closed and back when it is opened", async () => {
    await start([notice("Team sync")]);
    await expect($(LEFT)).toBeDisplayed();
    await closeList();
    await expect($(NOTICE)).toBeDisplayed();
    await expect($(`${NOTICE} .event-card-when`)).toHaveText("5 分後 · 10:00–11:00");
    expect(await count(LEFT)).toBe(0);
    await expect($(COUNT)).toHaveText("1");
    await openList();
    await expect($(LEFT)).toBeDisplayed();
    expect(await count(NOTICE)).toBe(0);
    await expect($(COUNT)).toHaveText("1");
  });

  it("opens the section again for a card that comes to the pane while it is folded", async () => {
    await start([notice("Team sync")]);
    await expect($(LEFT)).toBeDisplayed();
    await pressList("orca-list-toggle");
    await browser.execute(() => document.querySelector<HTMLElement>('[data-screen="calendar"] .feat-fold')!.click());
    await expect($('[data-screen="calendar"] .feat-fold')).toHaveAttribute("aria-expanded", "false");
    await openList();
    await expect($(LEFT)).toBeDisplayed();
    await expect($('[data-screen="calendar"] .feat-fold')).toHaveAttribute("aria-expanded", "true");
  });
});
