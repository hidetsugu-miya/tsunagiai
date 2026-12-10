import type { DirectoryPeople } from "../../ts/bindings/DirectoryPeople";
import type { PersonWeek } from "../../ts/bindings/PersonWeek";
import type { Week } from "../../ts/bindings/Week";
import { account, boot, calendarChoices, callsOf, copiedTexts, count, holds, inbox, isoDate, meetUrl, mock, mocks, ownedCalendars, rejects, release, rfc, setClock, settle, stubClipboard, textsOf, waitForCalls, waitForCard, waitForCount, waitForText, weekOfToday, CARD, CARDS, WARN_CARDS } from "../support";

const eventButton = (title: string) => $(`//button[contains(@class, "cal-event") or contains(@class, "cal-chip")][contains(., "${title}")]`);

async function openCalendar() {
  await boot({ inbox: inbox(), calendar_week: weekOfToday() });
  await $("#nav-calendar").click();
  await waitForText("#cal-body .cal-name", "Team sync");
}

describe("calendar", () => {
  it("shows the week's events when opened from the sidebar", async () => {
    await boot({ inbox: inbox(), calendar_week: weekOfToday() });
    await expect($("#nav-calendar")).toBeEnabled();
    await $("#nav-calendar").click();
    await expect($("#calendar")).toBeDisplayed();
    await waitForText("#cal-body .cal-name", "Team sync");
    await expect(eventButton("Team sync").$(".cal-time")).toHaveText("10:00 - 11:00");
    await expect($("#cal-allday .cal-chip")).toHaveText("Holiday");
  });

  it("makes the bar above the week a place to drag the window by", async () => {
    await openCalendar();
    await expect($("#cal-bar")).toHaveAttribute("data-tauri-drag-region", "deep");
  });

  it("marks tentative and unanswered events", async () => {
    await boot({ inbox: inbox(), calendar_week: weekOfToday() });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await expect($("#cal-body .cal-event.tentative")).toHaveText(expect.stringContaining("Maybe lunch"));
    await expect($("#cal-body .cal-event.needs-action")).toHaveText(expect.stringContaining("Unanswered"));
  });

  it("asks for the week with the first day of the week, and starts the header on the day the week starts", async () => {
    await boot({ inbox: inbox(), calendar_first_day: 1, calendar_week: weekOfToday(1) });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    const calls = (await waitForCalls("calendar_week")) as { firstDay: number }[];
    expect(calls.every((c) => c.firstDay === 1)).toBe(true);
    await expect($("#cal-head .cal-day:nth-child(2)")).toHaveText(expect.stringContaining("月"));
    await expect($("#cal-head .cal-day:nth-child(8)")).toHaveText(expect.stringContaining("日"));
  });

  const failedWeek = (): Week => ({ ...weekOfToday(), failed: { [account]: "boom" }, calendarFailed: ["カレンダーの一覧を読めませんでした"] });

  it("tells the failures of the week's read in a card for each, as failures, with no band in the screen", async () => {
    await boot({ inbox: inbox(), calendar_week: failedWeek() });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await waitForCard(`${account} の予定の読み込みに失敗しました: boom`);
    await waitForCard("カレンダーの一覧を読めませんでした");
    expect(await count(CARDS)).toBe(2);
    expect(await count(WARN_CARDS)).toBe(0);
    expect(await count(".error-card-log")).toBe(2);
  });

  it("takes the cards of the failures off while another screen is shown, and draws them again when the calendar is", async () => {
    await boot({ inbox: inbox(), calendar_week: failedWeek() });
    await $("#nav-calendar").click();
    await waitForCard("カレンダーの一覧を読めませんでした");
    await $("#nav-mail").click();
    await waitForCount(CARDS, 0);
    await $("#nav-calendar").click();
    await waitForCount(CARDS, 2);
  });

  it("takes the cards of the failures off when a read of the week works", async () => {
    await boot({ inbox: inbox(), calendar_week: failedWeek() });
    await $("#nav-calendar").click();
    await waitForCard("カレンダーの一覧を読めませんでした");
    await mock("calendar_week", weekOfToday());
    await $("#cal-today").click();
    await waitForCount(CARDS, 0);
  });
});

const choiceBox = (name: string) => $(`//label[contains(@class, "cal-side-item")][contains(., "${name}")]/input`);

describe("calendar: calendar panel", () => {
  async function openPanel() {
    await boot({ inbox: inbox(), calendar_week: weekOfToday(), calendar_choices: calendarChoices() });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await waitForText("#cal-side-feed", "Work");
  }

  it("lists the calendars under the account, as mine and others, left of the week", async () => {
    await openPanel();
    expect(await count("#cal-side-bar, #cal-side-head, #cal-side-toggle")).toBe(0);
    expect(await browser.execute(() => document.getElementById("cal-side")!.firstElementChild!.id)).toBe("cal-month");
    expect(await count("#cal-side h1, #cal-side h2, #cal-side h3")).toBe(0);
    expect(await textsOf("#cal-side-feed > .cal-side-account .cal-side-email")).toEqual([account]);
    expect(await textsOf("#cal-side-feed .cal-side-body > *")).toEqual(["マイカレンダー", "Work", "他のカレンダー", "Holidays"]);
    await expect(choiceBox("Work")).toBeSelected();
    await expect(choiceBox("Holidays")).toBeSelected();
    const { side, scroll, width } = await browser.execute(() => {
      const rect = (id: string) => document.getElementById(id)!.getBoundingClientRect();
      return { side: rect("cal-side").right, scroll: rect("cal-scroll").left, width: rect("cal-side").width };
    });
    expect(width).toBe(248);
    expect(side).toBeLessThanOrEqual(scroll);
    expect(await browser.execute(() => getComputedStyle(document.querySelector(".cal-side-item input")!).accentColor)).toBe("rgb(30, 123, 82)");
  });

  it("draws the account as its avatar and address, and its calendars indented and held by a line", async () => {
    await openPanel();
    const row = $("#cal-side-feed > .cal-side-account");
    await expect(row.$(".cal-side-avatar")).toHaveText("M");
    const look = await browser.execute(() => {
      const avatar = document.querySelector(".cal-side-avatar") as HTMLElement;
      const body = document.querySelector(".cal-side-body") as HTMLElement;
      const accountRow = document.querySelector(".cal-side-account") as HTMLElement;
      return {
        avatar: avatar.style.background,
        line: getComputedStyle(body).borderLeftWidth,
        indented: body.getBoundingClientRect().left > accountRow.getBoundingClientRect().left,
      };
    });
    expect(look.avatar).not.toBe("");
    expect(look).toMatchObject({ line: "1px", indented: true });
  });

  it("folds the calendars of an account away and shows them again, by the account's row", async () => {
    await openPanel();
    const row = $("#cal-side-feed > .cal-side-account");
    await expect(row).toHaveAttribute("aria-expanded", "true");
    await expect($(".cal-side-body")).toBeDisplayed();
    await row.click();
    await expect(row).toHaveAttribute("aria-expanded", "false");
    await expect($(".cal-side-body")).not.toBeDisplayed();
    await row.click();
    await expect(row).toHaveAttribute("aria-expanded", "true");
    await expect(choiceBox("Work")).toBeDisplayed();
  });

  it("closes the panel with the one button of the bar, which stays where it is, the week takes its width, and opens it again", async () => {
    await openPanel();
    const scrollWidth = () => browser.execute(() => document.getElementById("cal-scroll")!.getBoundingClientRect().width);
    const toggleAt = () => browser.execute(() => {
      const r = document.getElementById("cal-bar-toggle")!.getBoundingClientRect();
      return { left: r.left, top: r.top };
    });
    const open = await scrollWidth();
    const place = await toggleAt();
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#calendar .list-toggle")].map((b) => b.id))).toEqual(["cal-bar-toggle"]);
    expect(await browser.execute(() => document.getElementById("cal-bar")!.firstElementChild!.id)).toBe("cal-bar-toggle");
    await expect($("#cal-bar-toggle")).toHaveAttribute("aria-expanded", "true");
    await $("#cal-bar-toggle").click();
    await expect($("#cal-side")).not.toBeDisplayed();
    await expect($("#cal-bar-toggle")).toBeDisplayed();
    await expect($("#cal-bar-toggle")).toHaveAttribute("aria-expanded", "false");
    expect(await toggleAt()).toEqual(place);
    expect(await scrollWidth()).toBe(open + 248);
    await $("#cal-bar-toggle").click();
    await expect($("#cal-side")).toBeDisplayed();
    await expect($("#cal-bar-toggle")).toHaveAttribute("aria-expanded", "true");
    expect(await toggleAt()).toEqual(place);
    expect(await scrollWidth()).toBe(open);
    await expect(choiceBox("Work")).toBeSelected();
  });

  it("saves the choice when a calendar is unchecked, and the week loses its events", async () => {
    await openPanel();
    await expect($("#cal-allday .cal-chip")).toHaveText("Holiday");
    const setShown = await mock("set_calendar_shown", null);
    const week = weekOfToday();
    week.allDay = [];
    await mock("calendar_week", week);
    await choiceBox("Holidays").click();
    expect(await waitForCalls(setShown)).toEqual([{ account, calendarId: "holidays", shown: false }]);
    await waitForCount("#cal-allday .cal-chip", 0);
    await expect(choiceBox("Holidays")).not.toBeSelected();
    await expect(eventButton("Team sync").$(".cal-name")).toHaveText("Team sync");
  });

  it("keeps the box disabled while its choice is being saved", async () => {
    await openPanel();
    const setShown = await mock("set_calendar_shown", holds);
    await choiceBox("Holidays").click();
    await waitForCalls(setShown);
    await expect(choiceBox("Holidays")).toBeDisabled();
    await release(setShown, null);
    await expect(choiceBox("Holidays")).toBeEnabled();
  });

  it("saves the choice when it is checked again", async () => {
    const choices = calendarChoices();
    choices.accounts[0].calendars[1].shown = false;
    await boot({ inbox: inbox(), calendar_week: weekOfToday(), calendar_choices: choices });
    await $("#nav-calendar").click();
    await waitForText("#cal-side-feed", "Holidays");
    await expect(choiceBox("Holidays")).not.toBeSelected();
    const setShown = await mock("set_calendar_shown", null);
    await choiceBox("Holidays").click();
    expect(await waitForCalls(setShown)).toEqual([{ account, calendarId: "holidays", shown: true }]);
  });

  it("puts the box back and shows the error when the choice cannot be saved", async () => {
    await openPanel();
    const setShown = await mock("set_calendar_shown", rejects("保存できません"));
    await choiceBox("Work").click();
    await waitForCalls(setShown);
    await waitForText(CARD, "保存できません");
    await expect(choiceBox("Work")).toBeSelected();
    await expect($("#cal-allday .cal-chip")).toHaveText("Holiday");
  });
});

async function redrawWith(week: Week) {
  await mock("calendar_week", week);
  await browser.execute(async () => {
    const path = "/js/calendar.js";
    const calendar = (await import(path)) as { loadCalendar(refresh: boolean): Promise<void> };
    await calendar.loadCalendar(true);
  });
}

// Not WebDriver's element click: it only calls el.click() and then el.focus(), so it sends no pointerdown and takes the focus back.
const press = (target: ChainablePromiseElement) => browser.action("pointer").move({ origin: target }).down().up().perform();

function weekTitle(firstDay = 0) {
  const [y, m, d] = weekOfToday(firstDay).weekStart.split("-").map(Number);
  const middle = new Date(y, m - 1, d + 3);
  return `${middle.getFullYear()}年${middle.getMonth() + 1}月`;
}

const weekAsked = (date: string) =>
  browser.waitUntil(async () => ((await callsOf("calendar_week")) as { date: string }[]).some((c) => c.date === date), { timeoutMsg: `the week of ${date} was not asked for` });

describe("calendar: header", () => {
  it("has the toggle, today, the arrows and the month in the band of the Todo header, across the whole width over the panel", async () => {
    await boot({ inbox: inbox(), calendar_week: weekOfToday(), calendar_choices: calendarChoices() });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await expect($("#cal-title")).toHaveText(weekTitle());
    const bar = await browser.execute(() => {
      const left = (id: string) => document.getElementById(id)!.getBoundingClientRect().left;
      const style = (id: string) => getComputedStyle(document.getElementById(id)!);
      const box = (id: string) => {
        const { left, right, top, bottom } = document.getElementById(id)!.getBoundingClientRect();
        return { left, right, top, bottom };
      };
      return {
        order: ["cal-bar-toggle", "cal-today", "cal-prev", "cal-next", "cal-title"].sort((a, b) => left(a) - left(b)),
        background: style("cal-bar").backgroundColor,
        underline: style("cal-bar").borderBottomWidth,
        bar: box("cal-bar"),
        screen: box("calendar"),
        side: box("cal-side"),
        main: box("cal-main"),
        soft: getComputedStyle(document.documentElement).getPropertyValue("--soft").trim(),
      };
    });
    expect(bar.order).toEqual(["cal-bar-toggle", "cal-today", "cal-prev", "cal-next", "cal-title"]);
    expect(bar.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(bar.underline).toBe("2px");
    expect(bar.bar.left).toBe(bar.screen.left);
    expect(bar.bar.right).toBe(bar.screen.right);
    expect(bar.side.top).toBeGreaterThanOrEqual(bar.bar.bottom);
    expect(bar.main.top).toBeGreaterThanOrEqual(bar.bar.bottom);
    expect(bar.side.left).toBe(bar.screen.left);
  });

  it("still goes to the week before and after, and to today", async () => {
    await boot({ inbox: inbox(), calendar_week: weekOfToday(), calendar_choices: calendarChoices() });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await mock("calendar_week", weekOfToday());
    const day = (days: number) => {
      const d = new Date();
      d.setDate(d.getDate() + days);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    await $("#cal-next").click();
    await weekAsked(day(7));
    await $("#cal-prev").click();
    await $("#cal-prev").click();
    await weekAsked(day(-7));
    await $("#cal-today").click();
    await weekAsked(day(0));
  });
});

describe("calendar: month calendar", () => {
  async function openMonth(firstDay = 0) {
    await boot({ inbox: inbox(), calendar_first_day: firstDay, calendar_week: weekOfToday(firstDay), calendar_choices: calendarChoices() });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await waitForText("#cal-month .cal-mini-title", "年");
    await waitForCount("#cal-month .cal-mini-day.today", 1);
  }
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const otherWeek = (host: string) =>
    browser.execute((h) => {
      const current = document.querySelector(`${h} .cal-mini-row.current`)!;
      const row = (current.nextElementSibling ?? current.previousElementSibling) as HTMLElement;
      return (row.querySelectorAll(".cal-mini-day")[1] as HTMLElement).dataset.date!;
    }, host);

  it("is above the calendars with the month of the week, the weekdays from the first day, today in a circle and the shown week tinted", async () => {
    await openMonth(1);
    await expect($("#cal-month .cal-mini-title")).toHaveText(weekTitle(1));
    expect(await textsOf("#cal-month .cal-mini-row:first-child .cal-mini-wd")).toEqual(["月", "火", "水", "木", "金", "土", "日"]);
    await expect($("#cal-month .cal-mini-day.today")).toHaveAttribute("data-date", today());
    expect(await textsOf("#cal-month .cal-mini-row.current .cal-mini-day.today")).toHaveLength(1);
    expect(await browser.execute(() => (document.querySelector("#cal-month .cal-mini-row.current .cal-mini-day") as HTMLElement).dataset.date)).toBe(weekOfToday(1).weekStart);
    expect(await count("#cal-month .cal-mini-row.current")).toBe(1);
    expect(await browser.execute(() => getComputedStyle(document.querySelector("#cal-month .cal-mini-day.today")!).backgroundColor)).toBe("rgb(30, 123, 82)");
    expect(await browser.execute(() => Number(getComputedStyle(document.querySelector("#cal-month .cal-mini-day.other:not(.today)") ?? document.body).opacity))).toBeLessThan(1);
    expect(await browser.execute(() => document.getElementById("cal-month")!.getBoundingClientRect().bottom <= document.getElementById("cal-side-feed")!.getBoundingClientRect().top)).toBe(true);
  });

  it("moves the month with the arrows, and shows the week of a pressed day", async () => {
    await openMonth();
    await mock("calendar_week", weekOfToday());
    const title = await $("#cal-month .cal-mini-title").getText();
    await $('#cal-month button[aria-label="次の月"]').click();
    await browser.waitUntil(async () => (await $("#cal-month .cal-mini-title").getText()) !== title);
    await expect($("#cal-title")).toHaveText(weekTitle());
    await $('#cal-month button[aria-label="前の月"]').click();
    await expect($("#cal-month .cal-mini-title")).toHaveText(title);
    const date = await otherWeek("#cal-month");
    await $(`#cal-month .cal-mini-day[data-date="${date}"]`).click();
    await weekAsked(date);
    expect(await callsOf("calendar_week")).toContainEqual({ date, firstDay: 0, refresh: false });
  });

  it("goes back to the month of the week shown when today is pressed", async () => {
    await openMonth();
    const title = await $("#cal-month .cal-mini-title").getText();
    await $('#cal-month button[aria-label="次の月"]').click();
    await browser.waitUntil(async () => (await $("#cal-month .cal-mini-title").getText()) !== title);
    await $("#cal-today").click();
    await expect($("#cal-month .cal-mini-title")).toHaveText(title);
    await expect($("#cal-month-pop .cal-mini-title")).toHaveText(title);
  });

  it("opens from the month of the bar, over the week, also while the panel is closed, and shows the week of a pressed day and closes", async () => {
    await openMonth();
    await mock("calendar_week", weekOfToday());
    await $("#cal-bar-toggle").click();
    await expect($("#cal-month")).not.toBeDisplayed();
    await expect($("#cal-month-pop")).not.toBeDisplayed();
    await expect($("#cal-title")).toHaveAttribute("aria-expanded", "false");
    await $("#cal-title").click();
    await expect($("#cal-month-pop")).toBeDisplayed();
    await expect($("#cal-title")).toHaveAttribute("aria-expanded", "true");
    await expect($("#cal-month-pop .cal-mini-title")).toHaveText(weekTitle());
    expect(await browser.execute(() => document.getElementById("cal-month-pop")!.getBoundingClientRect().top >= document.getElementById("cal-bar")!.getBoundingClientRect().bottom)).toBe(true);
    const date = await otherWeek("#cal-month-pop");
    await $(`#cal-month-pop .cal-mini-day[data-date="${date}"]`).click();
    await weekAsked(date);
    await expect($("#cal-month-pop")).not.toBeDisplayed();
    await expect($("#cal-title")).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on Escape, on a click elsewhere and on the month of the bar", async () => {
    await openMonth();
    await $("#cal-title").click();
    await expect($("#cal-month-pop")).toBeDisplayed();
    await browser.keys("Escape");
    await expect($("#cal-month-pop")).not.toBeDisplayed();
    await $("#cal-title").click();
    await expect($("#cal-month-pop")).toBeDisplayed();
    await press($("#cal-body"));
    await expect($("#cal-month-pop")).not.toBeDisplayed();
    await $("#cal-title").click();
    await expect($("#cal-month-pop")).toBeDisplayed();
    await $("#cal-title").click();
    await expect($("#cal-month-pop")).not.toBeDisplayed();
  });
});

describe("calendar: event detail", () => {
  it("opens beside a timed event, inside the window, with each item and the Meet link", async () => {
    await openCalendar();
    const event = eventButton("Team sync");
    await event.click();
    const pop = $(".cal-pop");
    await expect(pop).toBeDisplayed();
    await expect(event).toHaveElementClass("selected");
    await expect(pop.$("h2")).toHaveText("Team sync");
    await expect(pop.$(".cal-pop-when")).toHaveText("11月2日（月）10:00 - 11:00");
    await expect(pop.$(".meet-join")).toHaveAttribute("href", meetUrl);
    await expect(pop.$(".meet-join")).toHaveText("Meet に参加");
    expect(
      await browser.execute(() => {
        const s = getComputedStyle(document.querySelector(".meet-join")!);
        return [s.height, s.fontSize, s.color, s.borderRadius];
      }),
    ).toEqual(["36px", "13px", "rgb(255, 255, 255)", "18px"]);
    await expect(pop.$(".cal-pop-url span")).toHaveText("meet.google.com/abc-defg-hij");
    await expect(pop.$('button[aria-label="URL をコピー"]')).toBeDisplayed();
    await expect(pop).toHaveText(expect.stringContaining("Room B"));
    await expect(pop.$(".cal-pop-desc")).toHaveText(expect.stringContaining("Review the plan."));
    await expect(pop.$(".cal-pop-desc a")).toHaveAttribute("href", "https://example.com/plan");
    await expect(pop).toHaveText(expect.stringContaining("参加者 6人（承諾 4）"));
    await expect(pop.$(".cal-pop-cal")).toHaveText("Work ・ me@example.com");
    await expect(pop.$(".status.ok")).toHaveText("承諾");
    const { box, frame, win } = await browser.execute(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const [b, f] = [rect(".cal-event.selected"), rect(".cal-pop")];
      return {
        box: { left: b.left, right: b.right },
        frame: { left: f.left, right: f.right, top: f.top, bottom: f.bottom },
        win: { width: innerWidth, height: innerHeight },
      };
    });
    expect(frame.left >= box.right || frame.right <= box.left).toBe(true);
    expect(frame.left).toBeGreaterThanOrEqual(0);
    expect(frame.top).toBeGreaterThanOrEqual(0);
    expect(frame.right).toBeLessThanOrEqual(win.width);
    expect(frame.bottom).toBeLessThanOrEqual(win.height);
  });

  it("keeps the destination of a link in the description whose text is not the URL", async () => {
    const week = weekOfToday();
    week.timed[0].description = 'See <a href="https://example.com/x">資料</a> first.';
    await boot({ inbox: inbox(), calendar_week: week });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await eventButton("Team sync").click();
    const desc = $(".cal-pop .cal-pop-desc");
    await expect(desc).toHaveText("See 資料 (https://example.com/x) first.");
    await expect(desc.$("a")).toHaveAttribute("href", "https://example.com/x");
  });

  it("keeps a multi-day event open on the same day's item when the week is drawn again", async () => {
    const week = weekOfToday();
    const offsite = { ...week.allDay[0], summary: "Offsite", whenText: "11月3日（火）- 11月4日（水）終日" };
    week.allDay = [{ ...offsite, day: 1 }, { ...offsite, day: 2 }];
    await boot({ inbox: inbox(), calendar_week: week });
    await $("#nav-calendar").click();
    await waitForText("#cal-allday .cal-chip", "Offsite");
    const selectedDay = () =>
      browser.execute(() => [...document.querySelectorAll("#cal-allday > *")].findIndex((cell) => cell.querySelector(".cal-chip.selected")));
    await $$("#cal-allday .cal-chip")[1].click();
    expect(await selectedDay()).toBe(3);
    await redrawWith({ ...week, allDay: [...week.allDay, { ...week.allDay[0], day: 4, summary: "Extra" }] });
    await waitForText("#cal-allday", "Extra");
    await expect($(".cal-pop h2")).toHaveText("Offsite");
    expect(await selectedDay()).toBe(3);
  });

  it("keeps a bracketed URL of a plain-text description", async () => {
    const week = weekOfToday();
    week.timed[0].description = "Plan <https://example.com/a> first.";
    await boot({ inbox: inbox(), calendar_week: week });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await eventButton("Team sync").click();
    const desc = $(".cal-pop .cal-pop-desc");
    await expect(desc).toHaveText("Plan https://example.com/a first.");
    await expect(desc.$("a")).toHaveAttribute("href", "https://example.com/a");
  });

  it("leaves the URL of the app's own origin as text", async () => {
    const week = weekOfToday();
    week.timed[0].description = "Open http://tauri.localhost/x or https://example.com/y";
    await boot({ inbox: inbox(), calendar_week: week });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await eventButton("Team sync").click();
    const desc = $(".cal-pop .cal-pop-desc");
    await expect(desc).toHaveText("Open http://tauri.localhost/x or https://example.com/y");
    expect(await count(".cal-pop .cal-pop-desc a")).toBe(1);
    await expect(desc.$("a")).toHaveAttribute("href", "https://example.com/y");
  });

  it("updates the popover when the week is drawn again with a change", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toHaveText(expect.stringContaining("Room B"));
    const week = weekOfToday();
    week.timed[0].location = "Room C";
    await redrawWith(week);
    await waitForText(".cal-pop", "Room C");
    expect(await count(".cal-pop")).toBe(1);
    await expect(eventButton("Team sync")).toHaveElementClass("selected");
  });

  it("closes when the week is drawn again without the event", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toBeDisplayed();
    const week = weekOfToday();
    week.timed = week.timed.filter((e) => e.summary !== "Team sync");
    await redrawWith(week);
    await waitForCount(".cal-pop", 0);
    expect(await count(".cal-event.selected")).toBe(0);
  });

  it("keeps the focus inside the popover when the week is drawn again with a change", async () => {
    await openCalendar();
    await press(eventButton("Team sync"));
    await browser.execute(() => (document.querySelector('.cal-pop button[aria-label="URL をコピー"]') as HTMLElement).focus());
    const week = weekOfToday();
    week.timed[0].location = "Room C";
    await redrawWith(week);
    await waitForText(".cal-pop", "Room C");
    expect(await browser.execute(() => document.activeElement?.classList.contains("cal-pop") && document.activeElement.textContent?.includes("Room C"))).toBe(true);
  });

  it("closes when the window is resized", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toBeDisplayed();
    await browser.execute(() => window.dispatchEvent(new Event("resize")));
    await waitForCount(".cal-pop", 0);
  });

  it("copies the Meet URL", async () => {
    await openCalendar();
    await stubClipboard();
    await eventButton("Team sync").click();
    await $('.cal-pop button[aria-label="URL をコピー"]').click();
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "nothing was copied" });
    expect(await copiedTexts()).toEqual([meetUrl]);
  });

  it("leaves out the rows an event has no value for", async () => {
    await openCalendar();
    await eventButton("Maybe lunch").click();
    const pop = $(".cal-pop");
    await expect(pop.$("h2")).toHaveText("Maybe lunch");
    await expect(pop.$(".status.warn")).toHaveText("未定");
    expect(await count(".cal-pop .cal-pop-meet")).toBe(0);
    expect(await count(".cal-pop .cal-pop-row")).toBe(0);
    await eventButton("Unanswered").click();
    await expect($(".cal-pop .status.warn")).toHaveText("未回答");
  });

  it("opens an all-day event too", async () => {
    await openCalendar();
    const chip = eventButton("Holiday");
    await chip.click();
    const pop = $(".cal-pop");
    await expect(chip).toHaveElementClass("selected");
    await expect(pop.$("h2")).toHaveText("Holiday");
    await expect(pop.$(".cal-pop-when")).toHaveText("11月3日（火）終日");
    await expect(pop.$(".cal-pop-cal")).toHaveText("Holidays ・ me@example.com");
    expect(await count(".cal-pop .status")).toBe(0);
  });

  it("switches to another event and closes on the same one", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await expect($(".cal-pop h2")).toHaveText("Team sync");
    await eventButton("Maybe lunch").click();
    await waitForCount(".cal-pop", 1);
    await expect($(".cal-pop h2")).toHaveText("Maybe lunch");
    expect(await count(".cal-event.selected")).toBe(1);
    await eventButton("Maybe lunch").click();
    await waitForCount(".cal-pop", 0);
    expect(await count(".cal-event.selected")).toBe(0);
  });

  it("closes on Escape and gives the focus back to the event", async () => {
    await openCalendar();
    await press(eventButton("Team sync"));
    await expect($(".cal-pop")).toBeDisplayed();
    expect(await browser.execute(() => document.activeElement?.classList.contains("cal-pop"))).toBe(true);
    await browser.keys("Escape");
    await waitForCount(".cal-pop", 0);
    expect(await browser.execute(() => document.activeElement?.classList.contains("cal-event") && document.activeElement.textContent?.includes("Team sync"))).toBe(true);
  });

  it("closes on ✕ and gives the focus back to the event", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await $('.cal-pop button[aria-label="閉じる"]').click();
    await waitForCount(".cal-pop", 0);
    expect(await browser.execute(() => document.activeElement?.classList.contains("cal-event"))).toBe(true);
  });

  it("closes on a click elsewhere", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toBeDisplayed();
    await press($("#cal-title"));
    await waitForCount(".cal-pop", 0);
  });

  it("closes when the week moves", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toBeDisplayed();
    await $("#cal-next").click();
    await waitForCount(".cal-pop", 0);
  });

  it("closes when the week is scrolled", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toBeDisplayed();
    await browser.execute(() => {
      const scroll = document.getElementById("cal-scroll")!;
      // Either way, so the scroll moves even at the bottom.
      scroll.scrollTop += scroll.scrollTop > 40 ? -40 : 40;
    });
    await waitForCount(".cal-pop", 0);
  });

  it("closes when the screen changes", async () => {
    await openCalendar();
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toBeDisplayed();
    await $("#nav-settings").click();
    await waitForCount(".cal-pop", 0);
  });
});

describe("calendar: create an event", () => {
  const slotDay = new Date().getDay() === 6 ? 5 : new Date().getDay() + 1;
  const slotDate = () => {
    const d = new Date();
    d.setDate(d.getDate() + (slotDay - d.getDay()));
    return isoDate(d);
  };

  async function openCreateCalendar(owned = ownedCalendars()) {
    await boot({ inbox: inbox(), calendar_week: weekOfToday(), calendar_owned: owned });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
  }

  async function pressSlot(day: number, hour: number, minutes = 20) {
    const at = await browser.execute(
      (d, h, m) => {
        document.getElementById("cal-scroll")!.scrollTop = Math.max(0, h * 64 - 200);
        const r = document.getElementById("cal-body")!.children[d + 1].getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + h * 64 + (m / 60) * 64) };
      },
      day,
      hour,
      minutes,
    );
    await browser.action("pointer").move({ x: at.x, y: at.y }).down().up().perform();
  }

  const pressBand = (day: number) => browser.action("pointer").move({ origin: $(`#cal-allday > :nth-child(${day + 2})`), x: 0, y: 8 }).down().up().perform();

  // A key cannot fill the date and time fields, so they are set as a person does (the "input" event).
  const setField = (label: string, value: string) =>
    browser.execute(
      (l, v) => {
        const field = document.querySelector(`.cal-create [aria-label="${l}"]`) as HTMLInputElement;
        field.value = v;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      },
      label,
      value,
    );

  const guestInput = () => $('.cal-create [aria-label="ゲスト"]');

  it("draws a draft of one hour at the hour pressed and opens the form beside it, with the primary calendar", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    const pop = $(".cal-create");
    await expect(pop).toBeDisplayed();
    await expect($(".cal-draft")).toBeDisplayed();
    await expect($(".cal-draft")).toHaveText(expect.stringContaining("(件名なし)"));
    await expect($(".cal-draft")).toHaveText(expect.stringContaining("10:00 - 11:00"));
    const look = await browser.execute(() => {
      const draft = document.querySelector(".cal-draft") as HTMLElement;
      const col = draft.parentElement!;
      const frame = document.querySelector(".cal-create")!.getBoundingClientRect();
      const box = draft.getBoundingClientRect();
      return { top: box.top - col.getBoundingClientRect().top, height: box.height, column: [...document.getElementById("cal-body")!.children].indexOf(col), beside: frame.left >= box.right || frame.right <= box.left, inside: frame.right <= innerWidth && frame.bottom <= innerHeight };
    });
    expect(look).toEqual({ top: 640, height: 63, column: slotDay + 1, beside: true, inside: true });
    await expect(pop.$('[aria-label="タイトル"]')).toHaveAttribute("placeholder", "タイトルを追加");
    expect(await browser.execute(() => document.activeElement?.getAttribute("aria-label"))).toBe("タイトル");
    await expect(pop.$(".cal-create-when-summary")).toBeDisplayed();
    await expect(pop.$(".cal-create-when-summary")).toHaveText(expect.stringContaining("10:00 – 11:00"));
    await expect(pop.$('[aria-label="開始日"]')).toHaveValue(slotDate());
    await expect(pop.$('[aria-label="開始時刻"]')).toHaveValue("10:00");
    await expect(pop.$('[aria-label="終了日"]')).toHaveValue(slotDate());
    await expect(pop.$('[aria-label="終了時刻"]')).toHaveValue("11:00");
    await browser.waitUntil(async () => (await pop.$('[aria-label="カレンダー"]').getValue()) !== "", { timeoutMsg: "no calendar" });
    expect(await textsOf(".cal-create [aria-label='カレンダー'] option")).toEqual(["Work", "Me"]);
    expect(await browser.execute(() => (document.querySelector(".cal-create select") as HTMLSelectElement).selectedIndex)).toBe(1);
    await expect(pop.$('[aria-label="ゲスト"]')).toHaveAttribute("placeholder", "ゲストを追加");
    await expect(pop.$('[aria-label="説明"]')).toHaveAttribute("placeholder", "説明を追加");
    await expect(pop.$(".cal-create-meet-add")).toHaveText("Google Meet のビデオ会議を追加");
    await expect(pop.$(".text-btn.primary")).toHaveText("保存");
  });

  it("shows what is typed in the title on the draft, and moves the draft and the end with the start", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await $('.cal-create [aria-label="タイトル"]').setValue("Kickoff");
    await expect($(".cal-draft")).toHaveText(expect.stringContaining("Kickoff"));
    await setField("開始時刻", "13:30");
    await expect($('.cal-create [aria-label="終了時刻"]')).toHaveValue("14:30");
    await expect($(".cal-draft")).toHaveText(expect.stringContaining("13:30 - 14:30"));
    expect(await count(".cal-draft")).toBe(1);
  });

  it("makes an all-day event from the band, and draws a chip", async () => {
    await openCreateCalendar();
    await pressBand(slotDay);
    await expect($(".cal-create")).toBeDisplayed();
    await expect($(".cal-create-when-summary")).toHaveText(expect.stringContaining("終日"));
    await $('.cal-create [aria-label="日時を変更"]').click();
    const box = $(".cal-create-allday input");
    await expect(box).toBeSelected();
    await expect($('.cal-create [aria-label="開始時刻"]')).not.toBeDisplayed();
    await expect($('.cal-create [aria-label="終了時刻"]')).not.toBeDisplayed();
    await expect($('.cal-create [aria-label="開始日"]')).toHaveValue(slotDate());
    await expect($('.cal-create [aria-label="終了日"]')).toHaveValue(slotDate());
    await expect($(`#cal-allday > :nth-child(${slotDay + 2}) .cal-draft-chip`)).toHaveText("(件名なし)");
    expect(await count("#cal-body .cal-draft")).toBe(0);
    await box.click();
    await expect($('.cal-create [aria-label="開始時刻"]')).toBeDisplayed();
    await waitForCount("#cal-allday .cal-draft", 0);
    await expect($("#cal-body .cal-draft")).toBeDisplayed();
  });

  it("drags across an empty slot to create a 15-minute snapped draft and picks a time from the 15-minute menu", async () => {
    await openCreateCalendar();
    const span = await browser.execute((d) => {
      document.getElementById("cal-scroll")!.scrollTop = Math.max(0, 10 * 64 - 200);
      const r = document.getElementById("cal-body")!.children[d + 1].getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y1: Math.round(r.top + 10.25 * 64 + 2), y2: Math.round(r.top + 11.75 * 64) };
    }, slotDay);
    await browser.action("pointer").move({ x: span.x, y: span.y1 }).down().move({ x: span.x, y: span.y2, duration: 60 }).up().perform();
    await expect($(".cal-create")).toBeDisplayed();
    await expect($(".cal-create-when-summary")).toHaveText(expect.stringContaining("10:15 – 11:45"));
    await expect($(".cal-draft")).toHaveText(expect.stringContaining("10:15 - 11:45"));
    await $('.cal-create [aria-label="日時を変更"]').click();
    await $('.cal-create [aria-label="終了時刻"]').click();
    const opt = $('//div[contains(@class, "cal-create-time-menu") and not(@hidden)]//button[contains(., "11:15")]');
    await expect(opt).toBeDisplayed();
    await expect(opt).toHaveText(expect.stringContaining("(1時間)"));
    await browser.action("pointer").move({ origin: opt }).down().up().perform();
    await expect($('.cal-create [aria-label="終了時刻"]')).toHaveValue("11:15");
    await expect($(".cal-draft")).toHaveText(expect.stringContaining("10:15 - 11:15"));
  });

  it("opens the detail of an event, and no form, when an event is pressed", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await expect($(".cal-create")).toBeDisplayed();
    await eventButton("Team sync").click();
    await waitForCount(".cal-create", 0);
    await waitForCount(".cal-draft", 0);
    await expect($(".cal-pop h2")).toHaveText("Team sync");
    await eventButton("Team sync").click();
    await waitForCount(".cal-pop", 0);
    expect(await count(".cal-create")).toBe(0);
  });

  it("makes a chip of each guest with Enter, and takes one off with its ×", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await guestInput().setValue("ann@example.com");
    await browser.keys("Enter");
    await guestInput().setValue("bob@example.com,");
    await guestInput().setValue("cy@example.com");
    await $(".cal-create .cal-create-desc").click();
    expect(await textsOf(".cal-create .mail-reply-chip > span")).toEqual(["ann@example.com", "bob@example.com", "cy@example.com"]);
    await expect(guestInput()).toHaveValue("");
    await $('.cal-create button[aria-label="bob@example.com を外す"]').click();
    expect(await textsOf(".cal-create .mail-reply-chip > span")).toEqual(["ann@example.com", "cy@example.com"]);
  });

  it("does not add an address that a chip already shows, whatever its case", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await guestInput().setValue("ann@example.com");
    await browser.keys("Enter");
    await guestInput().setValue("Ann@Example.com");
    await browser.keys("Enter");
    await expect(guestInput()).toHaveValue("");
    expect(await textsOf(".cal-create .mail-reply-chip > span")).toEqual(["ann@example.com"]);
  });

  it("turns the Meet button into a card, which a × turns back", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await $(".cal-create-meet-add").click();
    await expect($(".cal-create-card")).toHaveText(expect.stringContaining("Google Meet"));
    await expect($(".cal-create-meet-add")).not.toExist();
    await $('.cal-create button[aria-label="Meet を外す"]').click();
    await expect($(".cal-create-meet-add")).toBeDisplayed();
    expect(await count(".cal-create-card")).toBe(0);
  });

  it("saves with the fields as they are, closes the form and reads the week again", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await $('.cal-create [aria-label="タイトル"]').setValue("Kickoff");
    await guestInput().setValue("ann@example.com");
    await browser.keys("Enter");
    await $(".cal-create-meet-add").click();
    await $('.cal-create [aria-label="説明"]').setValue("Plan the work.");
    await setField("終了時刻", "11:30");
    await browser.waitUntil(async () => !(await $(".cal-create .text-btn.primary").getAttribute("disabled")), { timeoutMsg: "save stays disabled" });
    const create = await mock("calendar_create_event", { id: "e1", meetUrl: null });
    const week = await mock("calendar_week", weekOfToday());
    await $(".cal-create .text-btn.primary").click();
    expect(await waitForCalls(create)).toEqual([
      {
        event: {
          account,
          calendarId: account,
          title: "Kickoff",
          allDay: false,
          start: rfc(slotDate(), "10:00"),
          end: rfc(slotDate(), "11:30"),
          guests: ["ann@example.com"],
          meet: true,
          description: "Plan the work.",
        },
      },
    ]);
    await waitForCount(".cal-create", 0);
    await waitForCount(".cal-draft", 0);
    expect(await waitForCalls(week)).toContainEqual({ date: expect.any(String), firstDay: 0, refresh: false });
  });

  it("saves an all-day event with dates, and no times", async () => {
    await openCreateCalendar();
    await pressBand(slotDay);
    await $('.cal-create [aria-label="タイトル"]').setValue("Trip");
    await browser.waitUntil(async () => !(await $(".cal-create .text-btn.primary").getAttribute("disabled")), { timeoutMsg: "save stays disabled" });
    const create = await mock("calendar_create_event", { id: "e2", meetUrl: null });
    await $(".cal-create .text-btn.primary").click();
    expect(await waitForCalls(create)).toEqual([
      { event: { account, calendarId: account, title: "Trip", allDay: true, start: slotDate(), end: slotDate(), guests: [], meet: false, description: "" } },
    ]);
  });

  it("keeps the save button disabled while it saves, so that it is not pressed twice", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await browser.waitUntil(async () => !(await $(".cal-create .text-btn.primary").getAttribute("disabled")), { timeoutMsg: "save stays disabled" });
    const create = await mock("calendar_create_event", holds);
    await $(".cal-create .text-btn.primary").click();
    await waitForCalls(create);
    await expect($(".cal-create .text-btn.primary")).toBeDisabled();
    await release(create, { id: "e3", meetUrl: null });
    await waitForCount(".cal-create", 0);
    expect(await callsOf(create)).toHaveLength(1);
  });

  it("shows the error in a card when the save fails, and keeps what was written", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await $('.cal-create [aria-label="タイトル"]').setValue("Kickoff");
    await guestInput().setValue("ann@example.com");
    await browser.keys("Enter");
    await $(".cal-create-meet-add").click();
    await $('.cal-create [aria-label="説明"]').setValue("Plan the work.");
    await browser.waitUntil(async () => !(await $(".cal-create .text-btn.primary").getAttribute("disabled")), { timeoutMsg: "save stays disabled" });
    const create = await mock("calendar_create_event", rejects("ゲストのメールアドレスの形が正しくありません: ann@example.com"));
    const week = await mock("calendar_week", weekOfToday());
    await $(".cal-create .text-btn.primary").click();
    await waitForCalls(create);
    await waitForCard("ゲストのメールアドレスの形が正しくありません: ann@example.com");
    await expect($('.cal-create [aria-label="タイトル"]')).toHaveValue("Kickoff");
    expect(await textsOf(".cal-create .mail-reply-chip > span")).toEqual(["ann@example.com"]);
    await expect($(".cal-create-card")).toBeDisplayed();
    await expect($('.cal-create [aria-label="説明"]')).toHaveValue("Plan the work.");
    await expect($(".cal-create .text-btn.primary")).toBeEnabled();
    await expect($(".cal-draft")).toBeDisplayed();
    expect(await callsOf(week)).toEqual([]);
  });

  it("asks to log in again in a warning card when the account has not granted the permission, and the card goes once it has logged in", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await browser.waitUntil(async () => !(await $(".cal-create .text-btn.primary").getAttribute("disabled")), { timeoutMsg: "save stays disabled" });
    const create = await mock("calendar_create_event", null);
    await $(".cal-create .text-btn.primary").click();
    await waitForCalls(create);
    await waitForCard(`${account} は予定を作るため再ログインが必要です`);
    expect(await count(WARN_CARDS)).toBe(1);
    const login = await mock("login", account);
    await $(".error-card-action").click();
    expect(await waitForCalls(login)).toEqual([{ loginHint: account }]);
    await waitForCount(CARDS, 0);
  });

  it("says in a card that the account must log in again when the form was closed during the save", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await browser.waitUntil(async () => !(await $(".cal-create .text-btn.primary").getAttribute("disabled")), { timeoutMsg: "save stays disabled" });
    const create = await mock("calendar_create_event", holds);
    await $(".cal-create .text-btn.primary").click();
    await waitForCalls(create);
    await browser.keys("Escape");
    await waitForCount(".cal-create", 0);
    await release(create, null);
    await waitForText(CARD, `${account} は予定を作るため再ログインが必要です`);
  });

  it("says why in cards when no calendar can be listed, and keeps the save button disabled", async () => {
    await openCreateCalendar({ accounts: [], needsLogin: [account], failed: { "you@example.com": "boom" } });
    await pressSlot(slotDay, 10);
    await waitForCard(`${account} はカレンダーを読むため再ログインが必要です`);
    await waitForCard("you@example.com のカレンダーの読み込みに失敗しました: boom");
    expect(await count(WARN_CARDS)).toBe(1);
    await expect($(".cal-create .text-btn.primary")).toBeDisabled();
    const login = await mock("login", account);
    await $(".error-card-action").click();
    expect(await waitForCalls(login)).toEqual([{ loginHint: account }]);
  });

  it("reads the owned calendars again at the next form when the last answer had none", async () => {
    await openCreateCalendar({ accounts: [], needsLogin: [], failed: { [account]: "boom" } });
    await pressSlot(slotDay, 10);
    await waitForCard("boom");
    await browser.keys("Escape");
    await waitForCount(".cal-create", 0);
    const owned = await mock("calendar_owned", ownedCalendars());
    await pressSlot(slotDay, 10);
    await waitForCalls(owned);
    await browser.waitUntil(async () => (await count(".cal-create select option")) === 2, { timeoutMsg: "no calendars" });
  });

  it("moves the form with the draft when the week is scrolled, and does not draw the draft again", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await browser.execute(() => {
      (document.querySelector(".cal-draft") as unknown as { kept: boolean }).kept = true;
    });
    await browser.execute(() => {
      const scroll = document.getElementById("cal-scroll")!;
      scroll.scrollTop += scroll.scrollTop > 40 ? -40 : 40;
    });
    // The scroll event is async: the draft is the same node and the form is open once it has been handled.
    await browser.pause(300);
    expect(await browser.execute(() => (document.querySelector(".cal-draft") as unknown as { kept?: boolean }).kept === true)).toBe(true);
    expect(await count(".cal-create")).toBe(1);
    expect(await count(".cal-draft")).toBe(1);
  });

  it("names the account beside each calendar when there are several accounts", async () => {
    const owned = ownedCalendars();
    owned.accounts.push({ account: "you@example.com", calendars: [{ id: "side", name: "Side", color: null, mine: true, shown: true }] });
    await openCreateCalendar(owned);
    await pressSlot(slotDay, 10);
    await browser.waitUntil(async () => (await count(".cal-create select option")) === 3, { timeoutMsg: "no calendars" });
    expect(await textsOf(".cal-create select option")).toEqual([`Work（${account}）`, `Me（${account}）`, "Side（you@example.com）"]);
    const create = await mock("calendar_create_event", { id: "e4", meetUrl: null });
    await browser.execute(() => {
      const select = document.querySelector(".cal-create select") as HTMLSelectElement;
      select.selectedIndex = 2;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await $(".cal-create .text-btn.primary").click();
    expect(((await waitForCalls(create)) as { event: { account: string; calendarId: string } }[])[0].event).toMatchObject({ account: "you@example.com", calendarId: "side" });
  });

  it("closes on Escape, and on ✕, and drops the draft", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await expect($(".cal-create")).toBeDisplayed();
    await browser.keys("Escape");
    await waitForCount(".cal-create", 0);
    await waitForCount(".cal-draft", 0);
    await pressSlot(slotDay, 10);
    await $('.cal-create button[aria-label="閉じる"]').click();
    await waitForCount(".cal-create", 0);
    await waitForCount(".cal-draft", 0);
  });

  it("closes on a press elsewhere, when the week moves and when the screen changes", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await press($("#cal-title"));
    await waitForCount(".cal-create", 0);
    await waitForCount(".cal-draft", 0);
    await pressSlot(slotDay, 10);
    await $("#cal-next").click();
    await waitForCount(".cal-create", 0);
    await pressSlot(slotDay, 10);
    await $("#nav-settings").click();
    await waitForCount(".cal-create", 0);
    await waitForCount(".cal-draft", 0);
  });

  it("keeps the form and the draft when the week is drawn again", async () => {
    await openCreateCalendar();
    await pressSlot(slotDay, 10);
    await $('.cal-create [aria-label="タイトル"]').setValue("Kickoff");
    const week = weekOfToday();
    week.timed[0].location = "Room C";
    await redrawWith(week);
    await waitForCount(".cal-draft", 1);
    await expect($(".cal-draft")).toHaveText(expect.stringContaining("Kickoff"));
    await expect($('.cal-create [aria-label="タイトル"]')).toHaveValue("Kickoff");
  });
});

describe("calendar: events that have ended", () => {
  const first = (new Date().getDay() + 4) % 7;
  const dayDate = (day: number) => {
    const d = new Date();
    d.setDate(d.getDate() + day - 3);
    return isoDate(d);
  };
  const pastWeek = (): Week => {
    const base = weekOfToday(first);
    const [sync, lunch, unanswered] = base.timed;
    const [holiday] = base.allDay;
    return {
      ...base,
      allDay: [
        holiday,
        { ...holiday, day: 2, summary: "Yesterday off", end: dayDate(2) },
        { ...holiday, day: 2, summary: "Trip", end: dayDate(4) },
      ],
      timed: [
        sync,
        lunch,
        unanswered,
        { ...sync, day: 2, startMin: 900, endMin: 960, summary: "Yesterday talk" },
        { ...lunch, day: 2, summary: "Declined yesterday", response: "declined" },
        { ...sync, day: 4, startMin: 480, endMin: 540, summary: "Tomorrow talk" },
      ],
    };
  };
  const openPastWeek = async () => {
    await boot({ inbox: inbox(), calendar_week: pastWeek() });
    await setClock(`${isoDate(new Date())}T12:00:00`);
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
  };

  it("fades a timed event that ended before now, today's and a day before's, and not one that is on or ahead", async () => {
    await openPastWeek();
    await expect(eventButton("Team sync")).toHaveElementClass("past");
    await expect(eventButton("Yesterday talk")).toHaveElementClass("past");
    await expect(eventButton("Maybe lunch")).not.toHaveElementClass("past");
    await expect(eventButton("Unanswered")).not.toHaveElementClass("past");
    await expect(eventButton("Tomorrow talk")).not.toHaveElementClass("past");
  });

  it("fades an all-day event whose last day is before today, and not one of today or one that goes on", async () => {
    await openPastWeek();
    await expect(eventButton("Yesterday off")).toHaveElementClass("past");
    await expect(eventButton("Holiday")).not.toHaveElementClass("past");
    await expect(eventButton("Trip")).not.toHaveElementClass("past");
  });

  it("keeps a declined event declined when it has ended", async () => {
    await openPastWeek();
    await expect(eventButton("Declined yesterday")).toHaveElementClass("past");
    await expect(eventButton("Declined yesterday")).toHaveElementClass("declined");
  });

  it("fades an event that ends by the time a week is drawn again", async () => {
    await openPastWeek();
    await expect(eventButton("Maybe lunch")).not.toHaveElementClass("past");
    await mock("calendar_week", { ...weekOfToday(first), weekStart: dayDate(7), allDay: [], timed: [] });
    await $("#cal-next").click();
    await waitForCount("#cal-body .cal-event", 0);
    await setClock(`${isoDate(new Date())}T13:30:00`);
    await mock("calendar_week", pastWeek());
    await $("#cal-today").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await expect(eventButton("Maybe lunch")).toHaveElementClass("past");
    await expect(eventButton("Unanswered")).not.toHaveElementClass("past");
  });
});

describe("calendar: overlapping events", () => {
  const overlapWeek = (): Week => {
    const base = weekOfToday();
    const [sync, lunch] = base.timed;
    return {
      ...base,
      timed: [
        { ...sync, left: 0, width: 500, layer: 1 },
        { ...lunch, left: 125, width: 875, layer: 0 },
      ],
    };
  };
  const openOverlapWeek = async () => {
    await boot({ inbox: inbox(), calendar_week: overlapWeek() });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
  };

  it("puts each box at the left and the width the week gives it", async () => {
    await openOverlapWeek();
    const styles = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#cal-body .cal-event")].map((b) => [b.querySelector(".cal-name")!.textContent, b.style.left, b.style.width]),
    );
    expect(styles).toContainEqual(["Team sync", "0%", "50%"]);
    expect(styles).toContainEqual(["Maybe lunch", "12.5%", "87.5%"]);
  });

  it("draws a box of a higher layer later, so that it is above the ones it overlaps", async () => {
    await openOverlapWeek();
    const order = await browser.execute(() => [...document.querySelectorAll("#cal-body .cal-event .cal-name")].map((n) => n.textContent));
    expect(order).toEqual(["Maybe lunch", "Team sync"]);
  });

  it("shows the time in a box that is wide enough, and not in one of half the day's width", async () => {
    await openOverlapWeek();
    await expect(eventButton("Maybe lunch").$(".cal-time")).toHaveText("12:00 - 13:00");
    await expect(eventButton("Team sync").$(".cal-time")).not.toExist();
  });
});

describe("calendar: guests", () => {
  const yamada = { account, name: "山田 太郎", email: "yamada@example.com" };
  const yamamoto = { account, name: "山本 花子", email: "yamamoto@example.com" };
  const directory = (...people: (typeof yamada)[]): DirectoryPeople => ({ people, needsLogin: [], failed: {} });

  const guestWeek = (): PersonWeek => {
    const mine = weekOfToday();
    const { day, ...event } = mine.timed[0];
    return {
      weekStart: mine.weekStart,
      allDay: [{ ...mine.allDay[0], summary: "出張" }],
      timed: [
        { ...event, day, startMin: 540, endMin: 600, summary: "顧客訪問" },
        { ...event, day, startMin: 780, endMin: 840, summary: "予定あり" },
      ],
      needsLogin: false,
    };
  };

  async function openGuests(people = directory(yamada, yamamoto)) {
    await boot({ inbox: inbox(), calendar_week: weekOfToday(), calendar_choices: calendarChoices(), calendar_search_people: people, calendar_person_week: guestWeek() });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
  }

  const search = async (text: string) => {
    await $("#cal-guest-input").setValue(text);
    await waitForText("#cal-guest-cands .cal-guest-name", "山田 太郎");
  };

  const choose = async (name: string) => {
    await $(`//button[contains(@class, "cal-guest-cand")][contains(., "${name}")]`).click();
    await waitForText("#cal-guest-chips .cal-guest-name", name);
  };

  const rect = (selector: string) =>
    browser.execute((s) => {
      const r = document.querySelector(s)!.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    }, selector);

  it("puts the field between the month calendar and the calendars, and shows no candidate and no chip before a search", async () => {
    await openGuests();
    expect(await browser.execute(() => [...document.getElementById("cal-side")!.children].map((c) => c.id))).toEqual(["cal-month", "cal-guest", "cal-side-feed"]);
    await expect($("#cal-guest .cal-guest-label")).toHaveText("ゲスト");
    expect(await $("#cal-guest-input").getAttribute("placeholder")).toBeNull();
    await expect($("#cal-guest-cands")).not.toBeDisplayed();
    await expect($("#cal-guest-chips")).not.toBeDisplayed();
  });

  it("searches the text typed and lists the people with their addresses", async () => {
    await openGuests();
    const calls = await mock("calendar_search_people", directory(yamada, yamamoto));
    await search("yama");
    expect(await waitForCalls(calls)).toEqual([{ text: "yama" }]);
    expect(await textsOf("#cal-guest-cands .cal-guest-name")).toEqual(["山田 太郎", "山本 花子"]);
    expect(await textsOf("#cal-guest-cands .cal-guest-mail")).toEqual(["yamada@example.com", "yamamoto@example.com"]);
  });

  it("lists a person found in two accounts once, and clears the candidates when the field is emptied", async () => {
    await openGuests(directory(yamada, { ...yamada, account: "other@example.com" }));
    await search("yama");
    expect(await count("#cal-guest-cands .cal-guest-cand")).toBe(1);
    await $("#cal-guest-input").setValue("");
    await expect($("#cal-guest-cands")).not.toBeDisplayed();
  });

  it("shows the person chosen as a chip, reads their week with the account that found them, and draws it right of the user's events in a color of its own", async () => {
    await openGuests();
    const calls = await mock("calendar_person_week", guestWeek());
    await search("yama");
    await choose("山田 太郎");
    await expect($("#cal-guest-chips .cal-side-group")).toHaveText("表示中");
    await expect($("#cal-guest-input")).toHaveValue("");
    await expect($("#cal-guest-cands")).not.toBeDisplayed();
    expect(await waitForCalls(calls)).toContainEqual({ account, email: "yamada@example.com", date: weekOfToday().weekStart, firstDay: 0 });
    await waitForCount("#cal-body .cal-guest", 2);
    expect(await textsOf("#cal-body .cal-guest .cal-name")).toEqual(["顧客訪問", "予定あり"]);
    await expect($("#cal-allday .cal-guest")).toHaveText("出張");
    const own = await rect('#cal-body .cal-event:not(.cal-guest)');
    const guest = await rect("#cal-body .cal-guest");
    expect(own.right).toBeLessThanOrEqual(guest.left + 1);
    const colors = await browser.execute(() => [".cal-event:not(.cal-guest)", ".cal-guest"].map((s) => (document.querySelector(`#cal-body ${s}`) as HTMLElement).style.getPropertyValue("--c")));
    expect(colors[0]).not.toBe(colors[1]);
    expect(await count("#cal-body button.cal-guest, #cal-allday button.cal-guest")).toBe(0);
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toBeDisplayed();
    // The press is sent to the box itself, since the popover may lie over it.
    await browser.execute(() => (document.querySelector("#cal-body .cal-guest") as HTMLElement).click());
    await waitForCount(".cal-pop", 0);
  });

  it("keeps the two guests in strips side by side, and takes the person off the candidates", async () => {
    await openGuests();
    await search("yama");
    await choose("山田 太郎");
    await $("#cal-guest-input").setValue("yama");
    await waitForText("#cal-guest-cands .cal-guest-name", "山本 花子");
    expect(await textsOf("#cal-guest-cands .cal-guest-name")).toEqual(["山本 花子"]);
    await $("#cal-guest-input").click();
    await browser.keys("Enter");
    await waitForCount("#cal-guest-chips .cal-guest-chip", 2);
    expect(await textsOf("#cal-guest-chips .cal-guest-name")).toEqual(["山田 太郎", "山本 花子"]);
    await waitForCount("#cal-body .cal-guest", 4);
    const strips = await browser.execute(() =>
      ["yamada@example.com", "yamamoto@example.com"].map((m) => {
        const r = document.querySelector(`#cal-body .cal-guest[data-guest="${m}"]`)!.getBoundingClientRect();
        return { left: r.left, right: r.right };
      }),
    );
    expect(strips[0].right).toBeLessThanOrEqual(strips[1].left + 1);
  });

  it("takes the person off with the ✕ of the chip, and the week gets its whole width back", async () => {
    await openGuests();
    await search("yama");
    await choose("山田 太郎");
    await waitForCount("#cal-body .cal-guest", 2);
    expect(await browser.execute(() => (document.querySelector("#cal-body .cal-event:not(.cal-guest)") as HTMLElement).style.width)).not.toBe("100%");
    await $('#cal-guest-chips button[aria-label="山田 太郎を外す"]').click();
    await waitForCount("#cal-guest-chips .cal-guest-chip", 0);
    await waitForCount("#cal-body .cal-guest, #cal-allday .cal-guest", 0);
    await expect($("#cal-guest-chips")).not.toBeDisplayed();
    expect(await browser.execute(() => (document.querySelector("#cal-body .cal-event") as HTMLElement).style.width)).toBe("100%");
  });

  it("reads the guest's week again with the week the screen moves to, and not at all once the guest is off", async () => {
    await openGuests();
    const calls = await mock("calendar_person_week", guestWeek());
    await search("yama");
    await choose("山田 太郎");
    await waitForCount("#cal-body .cal-guest", 2);
    await $("#cal-next").click();
    const [y, m, d] = weekOfToday().weekStart.split("-").map(Number);
    const next = isoDate(new Date(y, m - 1, d + 7));
    await browser.waitUntil(async () => ((await callsOf(calls)) as { date: string }[]).some((c) => c.date === next), { timeoutMsg: "the guest's next week was not read" });
    await $('#cal-guest-chips button[aria-label="山田 太郎を外す"]').click();
    const before = (await callsOf(calls)).length;
    await $("#cal-today").click();
    await waitForText("#cal-body .cal-name", "Team sync");
    await browser.pause(500);
    expect((await callsOf(calls)).length).toBe(before);
  });

  it("takes a guest off when the guest's account is gone", async () => {
    await openGuests();
    await search("yama");
    await choose("山田 太郎");
    await waitForCount("#cal-body .cal-guest", 2);
    await mock("calendar_choices", { accounts: [], needsLogin: [], failed: {} });
    await redrawWith(weekOfToday());
    await waitForCount("#cal-guest-chips .cal-guest-chip", 0);
    await waitForCount("#cal-body .cal-guest", 0);
  });

  it("asks an account of the search to log in again with a warning card", async () => {
    await openGuests({ people: [], needsLogin: [account], failed: {} });
    await $("#cal-guest-input").setValue("yama");
    await waitForCard(`${account} はユーザーを探すため再ログインが必要です`);
    expect(await count(WARN_CARDS)).toBe(1);
    await $("#nav-mail").click();
    await waitForCount(CARDS, 0);
  });

  it("tells an account whose directory failed in a card", async () => {
    await openGuests({ people: [], needsLogin: [], failed: { [account]: "boom" } });
    await $("#cal-guest-input").setValue("yama");
    await waitForCard(`${account} のユーザー検索に失敗しました: boom`);
  });

  it("shows the error when the search fails", async () => {
    await openGuests();
    await mock("calendar_search_people", rejects("検索できません"));
    await $("#cal-guest-input").setValue("yama");
    await waitForCard("検索できません");
  });

  it("asks the account of a guest whose week needs a login to log in again", async () => {
    await openGuests();
    await mock("calendar_person_week", { ...guestWeek(), allDay: [], timed: [], needsLogin: true });
    await search("yama");
    await choose("山田 太郎");
    await waitForCard(`${account} はユーザーを探すため再ログインが必要です`);
  });
});

describe("calendar: open an event in a window (C-2, #2513)", () => {
  const withIds = (): Week => {
    const week = weekOfToday();
    week.timed[0] = { ...week.timed[0], calendarId: "work", eventId: "ev1" };
    return week;
  };
  const tabOfEvent = `cal:${account}/work/ev1`;

  async function openWith(week: Week) {
    await boot({ inbox: inbox(), calendar_week: week });
    await $("#nav-calendar").click();
    await waitForText("#cal-body .cal-name", "Team sync");
  }

  // Whether the contextmenu was taken (its default was prevented).
  const rightClick = (title: string) =>
    browser.execute((t) => {
      const node = [...document.querySelectorAll<HTMLElement>("#cal-body .cal-event, #cal-allday .cal-chip")].find((n) => n.textContent?.includes(t))!;
      return !node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
    }, title);

  const pickMenu = () => $('.menu[role="menu"] button').click();

  it("opens a menu of 別ウィンドウで開く from a right click on an event, and closes the popover that is open", async () => {
    await openWith(withIds());
    await eventButton("Team sync").click();
    await expect($(".cal-pop")).toBeDisplayed();
    expect(await rightClick("Team sync")).toBe(true);
    expect(await textsOf('.menu[role="menu"] > *')).toEqual(["別ウィンドウで開く"]);
    expect(await count('.menu[role="menu"] svg')).toBe(1);
    expect(await count(".cal-pop")).toBe(0);
  });

  it("still opens the popover from a press on the event", async () => {
    await openWith(withIds());
    await eventButton("Team sync").click();
    await expect($(".cal-pop h2")).toHaveText("Team sync");
    expect(await count('.menu[role="menu"]')).toBe(0);
  });

  it("asks orca_popout_open for the tab of the event, with the day of the item", async () => {
    await openWith(withIds());
    const opened = await mock("orca_popout_open", "tab-1");
    await rightClick("Team sync");
    await pickMenu();
    expect(await waitForCalls(opened)).toEqual([
      {
        tab: {
          tab: tabOfEvent,
          project: "calendar",
          title: "Team sync",
          status: "done",
          label: "",
          environment: null,
          files: null,
          content: { kind: "calendarEvent", account, calendarId: "work", eventId: "ev1", date: isoDate(new Date()) },
        },
      },
    ]);
    expect(await count('.menu[role="menu"]')).toBe(0);
  });

  it("only brings the window of an event that has one to the front", async () => {
    await openWith(withIds());
    const opened = await mock("orca_popout_open", "tab-1");
    await rightClick("Team sync");
    await pickMenu();
    await waitForCalls(opened);
    const focused = await mock("orca_popout_focus", null);
    await rightClick("Team sync");
    await pickMenu();
    expect(await waitForCalls(focused)).toEqual([{ tab: tabOfEvent }]);
    expect(await callsOf(opened)).toHaveLength(1);
  });

  it("shows the failure of the window that could not be made as a card", async () => {
    await openWith(withIds());
    const opened = await mock("orca_popout_open", rejects("別ウィンドウを開けませんでした: test"));
    await rightClick("Team sync");
    await pickMenu();
    await waitForCalls(opened);
    await waitForCard("別ウィンドウを開けませんでした: test");
  });

  it("offers no menu for an event that has no ids, which a week kept by an older version holds", async () => {
    await openWith(weekOfToday());
    expect(await rightClick("Team sync")).toBe(false);
    expect(await count('.menu[role="menu"]')).toBe(0);
  });

  it("tells the windows of an event that the week was read, and tells none while there is no window", async () => {
    await openWith(withIds());
    const [read, weeks, opened] = await mocks({ orca_popout_calendar_read: null, calendar_week: withIds(), orca_popout_open: "tab-1" });
    await $("#cal-today").click();
    await waitForCalls(weeks);
    expect(await callsOf(read)).toEqual([]);
    await rightClick("Team sync");
    await pickMenu();
    await waitForCalls(opened);
    await mock("calendar_week", withIds());
    await $("#cal-today").click();
    expect((await waitForCalls(read)).length).toBeGreaterThan(0);
  });

  it("tells the windows of an event once for the week on the screen, not for the weeks it reads ahead", async () => {
    await openWith(withIds());
    const [opened] = await mocks({ orca_popout_open: "tab-1" });
    await rightClick("Team sync");
    await pickMenu();
    await waitForCalls(opened);
    const [read, weeks] = await mocks({ orca_popout_calendar_read: null, calendar_week: withIds() });
    await $("#cal-next").click();
    await waitForCalls(weeks, 2);
    await settle();
    expect(await callsOf(read)).toHaveLength(1);
  });
});
