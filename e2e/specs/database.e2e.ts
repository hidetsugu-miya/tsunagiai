import type { OrcaStarted } from "../../ts/bindings/OrcaStarted";
import { orcaOverview as placedOverview, streamList as placedStream, studio } from "../orca-support";
import { boot, callsOf, copiedTexts, count, databaseCell, databaseColumn, databaseNull, databaseProfile, databaseRecords, databaseSchema, databaseSchemaTable, databaseSqlResult, databaseSqlRun, databaseSqlStatement, databaseStructure, databaseTable, emitEvent, holds, inbox, mock, mocks, onceId, orcaOverview, orcaTerminal, orcaWorktree, rejects, release, sendClaudeCode, sendStream, sendTerm, stubClipboard, textsOf, timers, waitForCalls, waitForCount, CARD, CARDS, waitForCard, waitForLog } from "../support";

const direct = databaseProfile("p1", "Example direct");
// The read of the list at an interval (#866) put so far off that a spec that counts the reads of the list meets none of it.
const still = timers({ databaseProfiles: 600000 });
const tunnel = databaseProfile("p2", "Example tunnel", { script: "exec forward-port \"$TSUNAGIAI_PORT\"", dbHost: "db.internal.example.com", passwordSaved: true });

async function openDatabase(profiles = [direct, tunnel], fixtures: Record<string, unknown> = {}) {
  await boot({ inbox: inbox(), database_profiles: profiles, ...fixtures });
  await $("#nav-database").click();
  await expect($("#database")).toBeDisplayed();
  await waitForCount("#database-side-feed .database-item", profiles.length);
}

const names = () => textsOf("#database-side-feed .database-btn");
// The plus pressed in the page: the driver's click focuses the element it clicked after the handler ran, which would take the focus from the first field that the edit pane gives it (a real press focuses the plus before the handler runs).
const pressAdd = () => browser.execute((once) => window.__e2e_once__(once) && document.getElementById("database-add")!.click(), onceId());
const rightPress = (id: string, at?: { x: number; y: number }) =>
  browser.execute(
    (key, point, once) => {
      if (!window.__e2e_once__(once)) return;
      const row = document.querySelector(`#database-side-feed [data-key="${key}"]`)!;
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: point?.x ?? r.left + 40, clientY: point?.y ?? r.top + r.height / 2 }));
    },
    id,
    at,
    onceId(),
  );
const pickFromMenu = async (id: string, label: "接続情報" | "編集" | "切断" | "削除") => {
  await rightPress(id);
  const at = (await textsOf('.menu button[role="menuitem"]')).indexOf(label);
  if (at < 0) throw new Error(`no ${label} in the menu`);
  await $(`.menu button[role="menuitem"]:nth-child(${at + 1})`).click();
};
const field = (name: string) => $(`#database-form [name="${name}"]`);
const typed = { id: "", name: "Example new", username: "reader", script: "", dbHost: "db.example.com", dbPort: 3306 };
const fillDirect = async () => {
  await field("name").setValue("Example new");
  await field("username").setValue("reader");
  await field("dbHost").setValue("db.example.com");
};

describe("database", () => {
  it("has a button with a drawn icon and the label データベース, last before the bottom group, that opens the two-part screen and reads the connections", async () => {
    await openDatabase([direct, tunnel], still);
    const nav = $("#nav-database");
    await expect(nav).toHaveAttribute("aria-label", "データベース");
    await expect(nav).toHaveAttribute("aria-current", "page");
    expect((await nav.getText()).trim()).toBe("データベース");
    await expect(nav.$("svg")).toExist();
    await expect($("#database-side")).toBeDisplayed();
    await expect($("#database-pane")).toBeDisplayed();
    await expect($("#database-side-split")).toBeDisplayed();
    expect(await callsOf("database_profiles")).toEqual([null]);
  });

  it("opens the menu at the pointer on a right press of a row, with no button of a menu in the row", async () => {
    await openDatabase();
    expect(await count("#database-side-feed .database-item button")).toBe(2);
    expect(await count("#database-side-feed .database-more")).toBe(0);
    await rightPress("p1", { x: 120, y: 90 });
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["接続情報", "編集", "削除"]);
    const at = await browser.execute(() => {
      const r = document.querySelector(".menu")!.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top) };
    });
    expect(at).toEqual({ x: 120, y: 90 });
    await expect($('#database-side-feed [data-key="p1"]')).toHaveAttribute("aria-expanded", "false");
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
  });

  it("lists the connections by name, in the order Rust gives them, with no text that explains", async () => {
    await openDatabase();
    expect(await names()).toEqual(["Example direct", "Example tunnel"]);
    await expect($("#database-add")).toHaveAttribute("aria-label", "接続を追加");
    expect(await textsOf("#database-side-feed")).toEqual(["Example directExample tunnel"]);
    expect(await count("#database-form")).toBe(0);
    await expect($("#database-edit")).not.toBeDisplayed();
    expect(await count("#database input[placeholder]")).toBe(0);
  });

  it("reads the list again each time the screen is shown", async () => {
    await openDatabase();
    await $("#nav-mail").click();
    const read = await mock("database_profiles", [direct]);
    await $("#nav-database").click();
    await waitForCalls(read);
    await waitForCount("#database-side-feed .database-item", 1);
    expect(await names()).toEqual(["Example direct"]);
  });

  it("writes the error of a read that fails to the log, and shows no connection", async () => {
    await boot({ inbox: inbox(), database_profiles: { __e2e_reject__: "接続の一覧を読めません" } });
    await $("#nav-database").click();
    await waitForLog("接続の一覧を読めません");
    await expect($(CARDS)).not.toExist();
    expect(await count("#database-side-feed .database-item")).toBe(0);
  });

  it("makes a press on a connection pressed, and the work pane stays empty", async () => {
    await openDatabase([direct, tunnel], still);
    await $('#database-side-feed [data-key="p2"]').click();
    await expect($('#database-side-feed [data-key="p2"]')).toHaveAttribute("aria-pressed", "true");
    await expect($('#database-side-feed [data-key="p1"]')).toHaveAttribute("aria-pressed", "false");
    expect(await count("#database-work > *")).toBe(0);
    expect(await callsOf("database_profiles")).toEqual([null]);
  });
});

describe("database: register", () => {
  it("opens as a centered modal over a scrim from the plus without hiding the work pane, with the fields of a connection (the host, the port 3306 and the script all shown) and no tab", async () => {
    await openDatabase([]);
    await pressAdd();
    await expect($("#database-edit")).toBeDisplayed();
    await expect($("#database-edit")).toHaveElementClass("scrim");
    await expect($("#database-form")).toBeDisplayed();
    await expect($("#database-pane")).toBeDisplayed();
    await expect($("#database-side")).toBeDisplayed();
    await expect($("#database-form")).toHaveAttribute("role", "dialog");
    await expect($("#database-form")).toHaveAttribute("aria-modal", "true");
    await expect($("#database-form")).toHaveAttribute("aria-label", "接続を追加");
    await expect($("#database-form h1")).toHaveText("接続を追加");
    expect(await textsOf("#database-form .database-edit-head button")).toEqual(["", ""]);
    await expect($("#database-form .database-edit-close")).toHaveAttribute("aria-label", "閉じる");
    await expect($("#database-form .database-edit-close svg")).toExist();
    expect(await textsOf("#database-form .database-edit-foot button")).toEqual(["接続をテスト", "キャンセル", "保存"]);
    const row = await browser.execute(() => {
      const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const body = rect(".database-edit-body");
      const foot = rect(".database-edit-foot");
      const form = rect("#database-form");
      const probe = rect(".database-edit-foot > button");
      const actions = rect(".database-edit-actions");
      const buttons = [...document.querySelectorAll(".database-edit-foot button")].map((b) => b.getBoundingClientRect().top);
      return { width: Math.round(form.width), under: foot.top >= body.bottom, bottom: Math.round(form.bottom - foot.bottom), probeLeft: Math.round(probe.left - foot.left), actionsRight: Math.round(foot.right - actions.right), sameRow: Math.max(...buttons) - Math.min(...buttons) < 2, apart: actions.left > probe.right };
    });
    expect(row.width).toBeLessThanOrEqual(560);
    expect(row.under).toBe(true);
    expect(row.bottom).toBeLessThanOrEqual(2);
    expect(row.sameRow).toBe(true);
    expect(row.apart).toBe(true);
    expect(row.probeLeft).toBeLessThanOrEqual(32);
    expect(row.actionsRight).toBeLessThanOrEqual(32);
    expect(await count(".scrim")).toBe(1);
    expect(await count("#database-form .database-tab")).toBe(0);
    expect(await count('#database-form [role="tablist"]')).toBe(0);
    await expect(field("dbHost")).toBeDisplayed();
    await expect(field("dbHost")).toHaveValue("");
    await expect(field("dbPort")).toBeDisplayed();
    await expect(field("dbPort")).toHaveValue("3306");
    await expect(field("script")).toBeDisplayed();
    await expect(field("script")).toHaveValue("");
    expect(await browser.execute(() => document.activeElement?.getAttribute("name"))).toBe("name");
    expect(await count("#database-form [placeholder]")).toBe(0);
    expect(await count("#database-form .status:not([hidden])")).toBe(0);
    expect(await browser.execute(() => document.getElementById("content")!.inert)).toBe(false);
  });

  it("lists the fields in two columns with the host and port side by side before the optional script, and keeps what was typed in each", async () => {
    await openDatabase([]);
    await $("#database-add").click();
    expect(await textsOf("#database-form .database-label")).toEqual(["接続名", "ホスト", "ポート", "ユーザー名", "パスワード", "事前スクリプト"]);
    const layout = await browser.execute(() => {
      const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const nameLabel = rect('label[for="database-field-name"]');
      const nameInput = rect("#database-field-name");
      const host = rect("#database-field-host");
      const port = rect("#database-field-port");
      return {
        twoCol: nameLabel.right <= nameInput.left && Math.abs(nameLabel.top - nameInput.top) < 12,
        hostPortRow: host.right < port.left && Math.abs(host.top - port.top) < 2,
      };
    });
    expect(layout.twoCol).toBe(true);
    expect(layout.hostPortRow).toBe(true);
    await field("dbHost").setValue("127.0.0.1");
    await field("dbPort").setValue("3307");
    await field("script").setValue("exec forward-port $TSUNAGIAI_PORT");
    await expect(field("dbHost")).toHaveValue("127.0.0.1");
    await expect(field("dbPort")).toHaveValue("3307");
    await expect(field("script")).toHaveValue("exec forward-port $TSUNAGIAI_PORT");
  });

  it("saves a connection with no script, sends the id empty and the password, closes, and draws the list that Rust answers next", async () => {
    await openDatabase([direct]);
    const save = await mock("database_profile_save", databaseProfile("p3", "Example new", { passwordSaved: true }));
    await mock("database_profiles", [direct, databaseProfile("p3", "Example new")]);
    await $("#database-add").click();
    await fillDirect();
    await field("password").setValue("secret");
    await $("#database-form button[type=submit]").click();
    expect(await waitForCalls(save)).toEqual([{ profile: typed, password: "secret" }]);
    await expect($("#database-form")).not.toExist();
    await expect($("#database-edit")).not.toBeDisplayed();
    await expect($("#database-pane")).toBeDisplayed();
    await waitForCount("#database-side-feed .database-item", 2);
    expect(await names()).toEqual(["Example direct", "Example new"]);
  });

  it("sends the script as typed, with its line breaks, together with the host and the port as typed", async () => {
    await openDatabase([]);
    const save = await mock("database_profile_save", databaseProfile("p3", "Example new"));
    await mock("database_profiles", [databaseProfile("p3", "Example new")]);
    await $("#database-add").click();
    await fillDirect();
    await field("dbPort").setValue("3307");
    await field("script").setValue("#!/bin/sh\nexec forward-port $TSUNAGIAI_PORT");
    await $("#database-form button[type=submit]").click();
    expect(await waitForCalls(save)).toEqual([
      { profile: { ...typed, script: "#!/bin/sh\nexec forward-port $TSUNAGIAI_PORT", dbPort: 3307 }, password: "" },
    ]);
    await expect($("#database-form")).not.toExist();
  });

  it("sends an empty or non-numeric port as 0, which Rust refuses", async () => {
    await openDatabase([]);
    const save = await mock("database_profile_save", rejects("ポートは 1 から 65535 の間で入力してください"));
    await $("#database-add").click();
    await fillDirect();
    await field("dbPort").setValue("");
    await $("#database-form button[type=submit]").click();
    expect(await waitForCalls(save)).toEqual([{ profile: { ...typed, dbPort: 0 }, password: "" }]);
  });

  it("shows the reason of a refused save on a card, keeps the edit pane and what was typed, and saves again", async () => {
    await openDatabase([]);
    const save = await mock("database_profile_save", rejects("同じ名前の接続があります: Example new"));
    await $("#database-add").click();
    await fillDirect();
    await field("password").setValue("secret");
    await $("#database-form button[type=submit]").click();
    await waitForCalls(save);
    await waitForCard("同じ名前の接続があります: Example new");
    await expect($(CARDS)).toHaveAttribute("role", "alert");
    expect(await count("#database-form-error")).toBe(0);
    await expect($("#database-form")).toBeDisplayed();
    await expect(field("name")).toHaveValue("Example new");
    await expect(field("password")).toHaveValue("secret");
    await expect($("#database-form button[type=submit]")).toBeEnabled();
    const again = await mock("database_profile_save", databaseProfile("p3", "Example new"));
    await mock("database_profiles", [databaseProfile("p3", "Example new")]);
    await $("#database-form button[type=submit]").click();
    await waitForCalls(again);
    await expect($("#database-form")).not.toExist();
  });

  it("closes the edit pane when the keychain refuses after the connection was saved, shows the error on the screen, and lists the connection", async () => {
    await openDatabase([direct]);
    const message = "接続は保存しましたが、パスワードを保存できません: keychain is locked";
    const save = await mock("database_profile_save", rejects(message));
    await mock("database_profiles", [direct, databaseProfile("p3", "Example new")]);
    await $("#database-add").click();
    await fillDirect();
    await field("password").setValue("secret");
    await $("#database-form button[type=submit]").click();
    await waitForCalls(save);
    await expect($("#database-form")).not.toExist();
    await expect($(CARD)).toHaveText(message);
    await waitForCount("#database-side-feed .database-item", 2);
    expect(await names()).toEqual(["Example direct", "Example new"]);
  });

  it("closes on キャンセル, Escape, the close button and a press on the scrim, and calls nothing", async () => {
    await openDatabase([direct]);
    const save = await mock("database_profile_save", databaseProfile("p3", "x"));
    await $("#database-add").click();
    await fillDirect();
    await $("#database-form").$("button=キャンセル").click();
    await expect($("#database-form")).not.toExist();
    await expect($("#database-edit")).not.toBeDisplayed();
    expect(await count(".scrim")).toBe(0);
    await expect($("#database-pane")).toBeDisplayed();
    await pressAdd();
    await expect(field("name")).toHaveValue("");
    await browser.execute((once) => {
      if (!window.__e2e_once__(once)) return;
      document.querySelector('#database-form [name="name"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
    }, onceId());
    await expect($("#database-form")).toBeDisplayed();
    await browser.keys("Escape");
    await expect($("#database-form")).not.toExist();
    await expect($("#database-pane")).toBeDisplayed();
    await pressAdd();
    await $("#database-form .database-edit-close").click();
    await expect($("#database-form")).not.toExist();
    expect(await count(".scrim")).toBe(0);
    await pressAdd();
    await browser.execute((once) => {
      if (!window.__e2e_once__(once)) return;
      document.getElementById("database-edit")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    }, onceId());
    await expect($("#database-form")).not.toExist();
    expect(await count(".scrim")).toBe(0);
    expect(await callsOf(save)).toEqual([]);
  });

  it("closes when the screen is left", async () => {
    await openDatabase([direct]);
    await $("#database-add").click();
    await expect($("#database-form")).toBeDisplayed();
    await $("#nav-mail").click();
    await expect($("#database-form")).not.toExist();
    await $("#nav-database").click();
    await expect($("#database-pane")).toBeDisplayed();
    await expect($("#database-edit")).not.toBeDisplayed();
  });
});

describe("database: the fold of the list and the connection info (#2358)", () => {
  const widthOf = (selector: string) => browser.execute((s) => document.querySelector(s)!.getBoundingClientRect().width, selector);
  const idsOf = (selector: string) => browser.execute((s) => [document.querySelector(s)!.firstElementChild!.id, document.querySelector(s)!.lastElementChild!.id], selector);
  const info = (extra: Partial<Parameters<typeof databaseProfile>[2]> = {}) => databaseProfile("p3", "Example script", extra);

  it("has the toggle first in the side header, which has no title, and the plus last, and the toggle of the work header hidden", async () => {
    await openDatabase();
    const toggle = $("#database-side-toggle");
    await expect(toggle).toBeDisplayed();
    await expect(toggle).toHaveAttribute("aria-label", "接続一覧");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await count("#database-side-head h1")).toBe(0);
    expect(await idsOf("#database-side-head")).toEqual(["database-side-toggle", "database-add"]);
    await expect($("#database-header-toggle")).not.toBeDisplayed();
  });

  it("folds the list and its divider, gives the width to the work pane, shows the toggle first in the work header, and opens the list again", async () => {
    await openDatabase();
    const open = await widthOf("#database-pane");
    await $("#database-side-toggle").click();
    await expect($("#database-side")).not.toBeDisplayed();
    await expect($("#database-side-split")).not.toBeDisplayed();
    await expect($("#database-header-toggle")).toBeDisplayed();
    await expect($("#database-header-toggle")).toHaveAttribute("aria-label", "接続一覧");
    await expect($("#database-header-toggle")).toHaveAttribute("aria-expanded", "false");
    expect(await browser.execute(() => document.getElementById("database-header")!.firstElementChild!.id)).toBe("database-header-toggle");
    expect(await widthOf("#database-pane")).toBeGreaterThan(open);
    await $("#database-header-toggle").click();
    await expect($("#database-side")).toBeDisplayed();
    await expect($("#database-side-split")).toBeDisplayed();
    await expect($("#database-header-toggle")).not.toBeDisplayed();
    await expect($("#database-side-toggle")).toHaveAttribute("aria-expanded", "true");
    expect(await widthOf("#database-pane")).toBe(open);
    expect(await names()).toEqual(["Example direct", "Example tunnel"]);
  });

  it("opens 接続情報 first in the menu of a row, with the full name, the state, the address, the user and a saved password as a label with no value, and no body of the script", async () => {
    await openDatabase();
    await pickFromMenu("p2", "接続情報");
    const pop = $('.pop[role="dialog"]');
    await expect(pop).toBeDisplayed();
    await expect(pop).toHaveAttribute("aria-label", "Example tunnel の接続情報");
    expect(await textsOf(".database-info-name")).toEqual(["Example tunnel"]);
    expect(await textsOf(".database-info-head .status")).toEqual(["未接続"]);
    expect(await textsOf(".database-info-list dt")).toEqual(["ホスト", "ポート", "ユーザー名", "パスワード", "事前スクリプト"]);
    expect(await textsOf(".database-info-list dd")).toEqual(["db.internal.example.com", "3306", "reader", "保存済み", "あり（1 行）"]);
    await expect($(".database-info-list .status")).toHaveElementClass("ok");
    expect(await textsOf(".database-info .popup-actions .text-btn")).toEqual(["コピー", "編集"]);
    expect((await textsOf(".database-info"))[0]).not.toContain("forward-port");
    expect(await browser.execute(() => getComputedStyle(document.querySelector(".database-info-name")!).textOverflow)).toBe("clip");
    await browser.keys("Escape");
    await expect($(".database-info")).not.toExist();
  });

  it("says 未保存 for a connection with no saved password, なし for no script, and counts the lines of a script", async () => {
    await openDatabase([direct, info({ script: "echo a\necho b\n" })]);
    await pickFromMenu("p1", "接続情報");
    expect(await textsOf(".database-info-list dd")).toEqual(["db.example.com", "3306", "reader", "未保存", "なし"]);
    await expect($(".database-info-list .status")).toHaveElementClass("off");
    await browser.keys("Escape");
    await pickFromMenu("p3", "接続情報");
    expect((await textsOf(".database-info-list dd"))[4]).toBe("あり（2 行）");
  });

  it("shows the state of the connection in the popup: 接続しています while it opens", async () => {
    await openDatabase();
    const connect = await mock("database_connect", holds);
    await $('#database-side-feed [data-key="p1"]').click();
    await waitForCalls(connect);
    await pickFromMenu("p1", "接続情報");
    expect(await textsOf(".database-info-head .status")).toEqual(["接続しています"]);
    await expect($(".database-info-head .status")).toHaveElementClass("warn");
  });

  it("copies the name, the host, the port and the user name as four lines, and says so", async () => {
    await openDatabase();
    await stubClipboard();
    await pickFromMenu("p2", "接続情報");
    await $(".database-info .popup-actions .text-btn:nth-child(1)").click();
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the clipboard was never written" });
    expect(await copiedTexts()).toEqual(["名前: Example tunnel\nホスト: db.internal.example.com\nポート: 3306\nユーザー名: reader"]);
    await expect($(".toast")).toHaveText(expect.stringContaining("接続情報をコピーしました"));
  });

  it("closes the popup and opens the edit modal from 編集 of the popup", async () => {
    await openDatabase();
    await pickFromMenu("p2", "接続情報");
    await $(".database-info .popup-actions .text-btn:nth-child(2)").click();
    await expect($(".database-info")).not.toExist();
    await expect($("#database-form")).toHaveAttribute("aria-label", "接続を編集");
    await expect(field("name")).toHaveValue("Example tunnel");
  });
});

describe("database: edit", () => {
  it("opens the edit modal from the menu of a row with the fields filled, the host, the port and the script of a connection with a script, and a saved password shown as a status, not the password", async () => {
    await openDatabase();
    await pickFromMenu("p2", "編集");
    await expect($("#database-form")).toHaveAttribute("role", "dialog");
    await expect($("#database-form")).toHaveAttribute("aria-modal", "true");
    await expect($("#database-form")).toHaveAttribute("aria-label", "接続を編集");
    await expect($("#database-form h1")).toHaveText("接続を編集");
    await expect($("#database-pane")).toBeDisplayed();
    await expect(field("name")).toHaveValue("Example tunnel");
    await expect(field("username")).toHaveValue("reader");
    await expect(field("password")).toHaveValue("");
    await expect($("#database-form .status.ok:not([hidden])")).toHaveText("保存済み");
    await expect(field("script")).toBeDisplayed();
    await expect(field("script")).toHaveValue('exec forward-port "$TSUNAGIAI_PORT"');
    await expect(field("dbHost")).toBeDisplayed();
    await expect(field("dbHost")).toHaveValue("db.internal.example.com");
    await expect(field("dbPort")).toBeDisplayed();
    await expect(field("dbPort")).toHaveValue("3306");
  });

  it("shows the host and the port and an empty script for a connection with no script", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await expect(field("dbHost")).toHaveValue("db.example.com");
    await expect(field("dbPort")).toHaveValue("3306");
    await expect(field("script")).toBeDisplayed();
    await expect(field("script")).toHaveValue("");
  });

  it("shows the port 3306 and an empty host for a connection saved with a script and no host and no port", async () => {
    await openDatabase([databaseProfile("p4", "Example old", { script: "exec forward-port", dbHost: "", dbPort: 0 })]);
    await pickFromMenu("p4", "編集");
    await expect(field("script")).toHaveValue("exec forward-port");
    await expect(field("dbHost")).toHaveValue("");
    await expect(field("dbPort")).toHaveValue("3306");
  });

  it("shows no saved-password status for a connection with none", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await expect(field("name")).toHaveValue("Example direct");
    expect(await count("#database-form .status:not([hidden])")).toBe(0);
  });

  it("saves with the id of the connection and an empty password, and draws the renamed row", async () => {
    await openDatabase();
    const save = await mock("database_profile_save", databaseProfile("p2", "Example renamed", { passwordSaved: true }));
    await mock("database_profiles", [direct, { ...tunnel, name: "Example renamed" }]);
    await pickFromMenu("p2", "編集");
    await field("name").setValue("Example renamed");
    await $("#database-form button[type=submit]").click();
    expect(await waitForCalls(save)).toEqual([
      {
        profile: { id: "p2", name: "Example renamed", username: "reader", script: "exec forward-port \"$TSUNAGIAI_PORT\"", dbHost: "db.internal.example.com", dbPort: 3306 },
        password: "",
      },
    ]);
    await expect($("#database-form")).not.toExist();
    await browser.waitUntil(async () => (await names()).includes("Example renamed"));
    expect(await names()).toEqual(["Example direct", "Example renamed"]);
  });

  it("sends a new password when one is typed", async () => {
    await openDatabase();
    const save = await mock("database_profile_save", databaseProfile("p1", "Example direct", { passwordSaved: true }));
    await pickFromMenu("p1", "編集");
    await field("password").setValue("changed");
    await $("#database-form button[type=submit]").click();
    const [call] = (await waitForCalls(save)) as { profile: { id: string }; password: string }[];
    expect(call.profile.id).toBe("p1");
    expect(call.password).toBe("changed");
  });
});

describe("database: edit pane, the Claude tab and reload", () => {
  const toggle = () => $("#database-edit-terminal");
  const fast = timers({ databaseProfiles: 250 });
  const pane = () => $("#database-terminal");
  const tab = () => $("#database-claude-tab");
  const tabClose = () => $('#database-terminal-tabs [role="presentation"]:first-child .icon-btn');
  const orcaCommands = ["orca_terminal_create", "orca_stream_terminal", "orca_terminal_read", "orca_stream_input"];
  const noOrca = async () => {
    for (const command of orcaCommands) expect(await callsOf(command)).toEqual([]);
    await expect($('.pop[role="dialog"]')).not.toExist();
  };

  it("has an icon button with no text at the right end of the header of the edit pane, and the pane at the right closed with no process", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await expect(toggle()).toHaveAttribute("aria-label", "ターミナル");
    await expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect((await toggle().getText()).trim()).toBe("");
    await expect(toggle().$("svg")).toExist();
    await expect(pane()).not.toBeDisplayed();
    await expect($("#database-terminal-split")).not.toBeDisplayed();
    expect(await callsOf("claude_code_start")).toEqual([]);
    const atEnd = await browser.execute(() => {
      const head = document.querySelector(".database-edit-head")!.getBoundingClientRect();
      const button = document.getElementById("database-edit-terminal")!.getBoundingClientRect();
      const close = document.querySelector(".database-edit-close")!.getBoundingClientRect();
      return { inside: button.top >= head.top && button.bottom <= head.bottom, beforeClose: button.right <= close.left, gap: Math.round(head.right - close.right) };
    });
    expect(atEnd.inside).toBe(true);
    expect(atEnd.beforeClose).toBe(true);
    expect(atEnd.gap).toBeLessThanOrEqual(32);
  });

  it("opens the pane at the right of the edit pane with the Claude tab first and selected, started with the built-in tools, and no Orca command or worktree choice", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await toggle().click();
    await expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await expect(pane()).toBeDisplayed();
    await expect($("#database-terminal-split")).toBeDisplayed();
    await expect($("#database-form")).toBeDisplayed();
    const order = await browser.execute(() => {
      const left = (id: string) => document.getElementById(id)!.getBoundingClientRect().left;
      return left("database-edit") < left("database-terminal-split") && left("database-terminal-split") < left("database-terminal");
    });
    expect(order).toBe(true);
    expect(await textsOf('#database-terminal-tabs [role="tab"]')).toEqual(["Claude"]);
    await expect(tab()).toHaveAttribute("aria-selected", "true");
    const [start] = await waitForCalls("claude_code_start");
    expect(start).toMatchObject({ id: "database-claude", builtinTools: true, permissionMode: "manual" });
    await expect($("#database-claude-term.claude-code-pane")).toBeDisplayed();
    await noOrca();
  });

  it("opens the same pane from the icon of the work pane, with the icons in step, and starts the process once", async () => {
    await openDatabase();
    await $("#database-terminal-toggle").click();
    await expect(tab()).toBeDisplayed();
    await waitForCalls("claude_code_start");
    await pickFromMenu("p1", "編集");
    await expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await toggle().click();
    await expect(pane()).not.toBeDisplayed();
    await expect(toggle()).toHaveAttribute("aria-pressed", "false");
    await $("#database-form").$("button=キャンセル").click();
    await expect($("#database-terminal-toggle")).toHaveAttribute("aria-pressed", "false");
    await $("#database-terminal-toggle").click();
    await expect(pane()).toBeDisplayed();
    expect((await callsOf("claude_code_start")).length).toBe(1);
  });

  it("closes the pane with a second press and shows it again with a third, starting the process once and ending nothing", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await toggle().click();
    await waitForCalls("claude_code_start");
    const close = await mock("claude_code_close", null);
    await toggle().click();
    await expect(toggle()).toHaveAttribute("aria-pressed", "false");
    await expect(pane()).not.toBeDisplayed();
    await expect($("#database-terminal-split")).not.toBeDisplayed();
    await expect($("#database-form")).toBeDisplayed();
    await toggle().click();
    await expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await expect(pane()).toBeDisplayed();
    await expect(tab()).toHaveAttribute("aria-selected", "true");
    expect((await callsOf("claude_code_start")).length).toBe(1);
    expect(await callsOf(close)).toEqual([]);
    await noOrca();
  });

  it("keeps the process and the pane when the edit pane is closed, and keeps the process when the screen is left", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await toggle().click();
    await waitForCalls("claude_code_start");
    const close = await mock("claude_code_close", null);
    await $("#database-form").$("button=キャンセル").click();
    await expect($("#database-pane")).toBeDisplayed();
    await expect(pane()).toBeDisplayed();
    await expect($("#database-terminal-toggle")).toHaveAttribute("aria-pressed", "true");
    await $("#nav-mail").click();
    await $("#nav-database").click();
    await expect(pane()).toBeDisplayed();
    await expect(tab()).toHaveAttribute("aria-selected", "true");
    await pickFromMenu("p1", "編集");
    await expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await browser.pause(300);
    expect(await callsOf(close)).toEqual([]);
    expect((await callsOf("claude_code_start")).length).toBe(1);
  });

  it("drops the Claude tab and closes the pane when the process ends, and starts it again when the pane is opened", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await toggle().click();
    await waitForCalls("claude_code_start");
    await sendClaudeCode({ kind: "output", data: "old screen" });
    await sendClaudeCode({ kind: "ended", message: "Claude Code が終わりました", clean: true });
    await expect(tab()).not.toExist();
    await expect(pane()).not.toBeDisplayed();
    await expect(toggle()).toHaveAttribute("aria-pressed", "false");
    await expect($("#database-terminal-toggle")).toHaveAttribute("aria-pressed", "false");
    await toggle().click();
    await expect(tab()).toBeDisplayed();
    expect((await waitForCalls("claude_code_start", 2)).length).toBe(2);
    await noOrca();
  });

  it("keeps the Claude tab, the pane and the message when the process ends with an exit code", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await toggle().click();
    await waitForCalls("claude_code_start");
    await sendClaudeCode({ kind: "ended", message: "Claude Code が終わりました（終了コード 3）", clean: false });
    await browser.waitUntil(async () => (await $("#database-claude-term .xterm-rows").getText()).includes("終了コード 3"), { timeoutMsg: "the message of the end was never drawn" });
    await browser.pause(300);
    await expect(tab()).toBeDisplayed();
    await expect(pane()).toBeDisplayed();
    await expect(toggle()).toHaveAttribute("aria-pressed", "true");
    const close = await mock("claude_code_close", null);
    await tabClose().click();
    expect(await waitForCalls(close)).toEqual([{ id: "database-claude", launch: 1 }]);
    await expect(tab()).not.toExist();
    await expect(pane()).not.toBeDisplayed();
  });

  it("drops the Claude tab with its close button, ends the process, and closes the pane when no other tab is left", async () => {
    await openDatabase();
    await pickFromMenu("p1", "編集");
    await toggle().click();
    await waitForCalls("claude_code_start");
    const close = await mock("claude_code_close", null);
    await expect(tabClose()).toHaveAttribute("aria-label", "Claudeを閉じる");
    await tabClose().click();
    expect(await waitForCalls(close)).toEqual([{ id: "database-claude", launch: 1 }]);
    await expect(tab()).not.toExist();
    await expect(pane()).not.toBeDisplayed();
    await expect(toggle()).toHaveAttribute("aria-pressed", "false");
    await toggle().click();
    expect((await waitForCalls("claude_code_start", 2)).length).toBe(2);
  });

  it("keeps the Claude tab and the message of a start that failed", async () => {
    await openDatabase();
    await mock("claude_code_start", rejects("Claude Code が見つかりません。入れてから、もう一度試してください"));
    await $("#database-terminal-toggle").click();
    await waitForCalls("claude_code_start");
    await browser.waitUntil(async () => (await $("#database-claude-term .xterm-rows").getText()).includes("Claude Code が見つかりません"), { timeoutMsg: "the message of the failed start was never drawn" });
    await expect(tab()).toBeDisplayed();
    await expect(pane()).toBeDisplayed();
  });

  it("takes what was saved elsewhere into the fields that were not changed by hand, and leaves the ones that were", async () => {
    await openDatabase([direct, tunnel], fast);
    await pickFromMenu("p1", "編集");
    await field("name").setValue("Typed by hand");
    await mock("database_profiles", [databaseProfile("p1", "Saved elsewhere", { username: "writer", dbHost: "db2.example.com", dbPort: 3307 }), tunnel]);
    await expect(field("username")).toHaveValue("writer");
    await expect(field("dbHost")).toHaveValue("db2.example.com");
    await expect(field("dbPort")).toHaveValue("3307");
    await expect(field("name")).toHaveValue("Typed by hand");
    await expect($('#database-side-feed [data-key="p1"]')).toHaveText("Saved elsewhere");
  });

  it("fills the script when a script was saved elsewhere, unless the script was typed by hand", async () => {
    await openDatabase([direct, tunnel], fast);
    await pickFromMenu("p1", "編集");
    await mock("database_profiles", [databaseProfile("p1", "Example direct", { script: 'exec forward-port "$TSUNAGIAI_PORT"' }), tunnel]);
    await expect(field("script")).toHaveValue('exec forward-port "$TSUNAGIAI_PORT"');
    await expect(field("dbHost")).toHaveValue("db.example.com");
    await expect(field("dbPort")).toHaveValue("3306");

    await $("#database-form").$("button=キャンセル").click();
    await pickFromMenu("p2", "編集");
    await field("script").setValue("exec typed-by-hand");
    await mock("database_profiles", [direct, { ...tunnel, script: "exec other-forward" }]);
    await browser.pause(300);
    await expect(field("script")).toHaveValue("exec typed-by-hand");
  });

  it("keeps the pane as it is when the connection is gone from the list", async () => {
    await openDatabase([direct, tunnel], fast);
    await pickFromMenu("p1", "編集");
    await field("username").setValue("typed");
    const read = await mock("database_profiles", [tunnel]);
    await waitForCalls(read);
    await waitForCount("#database-side-feed .database-item", 1);
    await browser.pause(400);
    await expect($("#database-form")).toBeDisplayed();
    await expect(field("name")).toHaveValue("Example direct");
    await expect(field("username")).toHaveValue("typed");
  });
});

describe("database: the list is read while the screen is shown", () => {
  const fast = timers({ databaseProfiles: 250 });
  // A spec that sees that nothing is read waits 3.6 periods of this.
  const quick = timers({ databaseProfiles: 100 });
  const added = databaseProfile("p3", "Example added by Claude Code");

  it("draws a connection that was saved elsewhere with no edit pane open, with the same command as every read of the list", async () => {
    await openDatabase([direct, tunnel], fast);
    const read = await mock("database_profiles", [direct, tunnel, added]);
    await waitForCount("#database-side-feed .database-item", 3);
    expect(await names()).toEqual(["Example direct", "Example tunnel", "Example added by Claude Code"]);
    const calls = await callsOf(read);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls.every((c) => c === null)).toBe(true);
  });

  it("draws it with the edit pane of a new connection open, and leaves what was typed there", async () => {
    await openDatabase([direct, tunnel], fast);
    await pressAdd();
    await field("name").setValue("Typed by hand");
    await mock("database_profiles", [direct, tunnel, added]);
    await waitForCount("#database-side-feed .database-item", 3);
    await expect($("#database-form")).toBeDisplayed();
    await expect(field("name")).toHaveValue("Typed by hand");
  });

  it("keeps the focus and the open tree of a row when the list changes, and draws nothing when it does not", async () => {
    await openDatabase([direct, tunnel], fast);
    await mock("database_connect", ["shop"]);
    await $('#database-side-feed [data-key="p1"]').click();
    await expect($('#database-side-feed [data-key="p1"]')).toHaveAttribute("aria-expanded", "true");
    await browser.execute(() => {
      const row = document.querySelector('#database-side-feed [data-key="p1"]') as HTMLElement & { __seen?: boolean };
      row.__seen = true;
      row.focus();
    });
    const read = await mock("database_profiles", [direct, tunnel]);
    await waitForCalls(read, 3);
    const same = await browser.execute(() => (document.querySelector('#database-side-feed [data-key="p1"]') as HTMLElement & { __seen?: boolean }).__seen === true);
    expect(same).toBe(true);
    await mock("database_profiles", [direct, tunnel, added]);
    await waitForCount("#database-side-feed .database-item", 3);
    expect(await browser.execute(() => (document.activeElement as HTMLElement | null)?.dataset.key)).toBe("p1");
    await expect($('#database-side-feed [data-key="p1"]')).toHaveAttribute("aria-expanded", "true");
  });

  it("is one read at a time, with the edit pane's own read and the screen's together", async () => {
    await openDatabase([direct, tunnel], quick);
    await pickFromMenu("p1", "編集");
    const read = await mock("database_profiles", holds);
    await waitForCalls(read);
    await browser.pause(360);
    expect(await callsOf(read)).toHaveLength(1);
    await release(read, [direct, tunnel, added]);
    await waitForCount("#database-side-feed .database-item", 3);
  });

  it("stops reading when the screen is left, and reads again when it is shown", async () => {
    await openDatabase([direct, tunnel], quick);
    await $("#nav-mail").click();
    await browser.pause(600);
    const read = await mock("database_profiles", [direct, tunnel]);
    await browser.pause(360);
    expect(await callsOf(read)).toEqual([]);
    await $("#nav-database").click();
    await waitForCalls(read);
    await waitForCalls(read, 3);
  });

  it("keeps the list and shows no error when a read at an interval fails", async () => {
    await openDatabase([direct, tunnel], fast);
    const read = await mock("database_profiles", rejects("接続の一覧を読めません"));
    await waitForCalls(read, 2);
    expect(await names()).toEqual(["Example direct", "Example tunnel"]);
    await expect($(CARDS)).not.toExist();
  });
});

describe("database: delete", () => {
  const confirm = () => $('.pop[role="alertdialog"]');

  it("asks first, with the name, and calls nothing on キャンセル", async () => {
    await openDatabase();
    const del = await mock("database_profile_delete", null);
    await pickFromMenu("p1", "削除");
    await expect(confirm()).toBeDisplayed();
    await expect($('.pop[role="alertdialog"] p')).toHaveText("Example direct を完全に削除します。元に戻せません。");
    await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
    await expect(confirm()).not.toExist();
    expect(await callsOf(del)).toEqual([]);
    expect(await names()).toEqual(["Example direct", "Example tunnel"]);
  });

  it("deletes with the id on 削除 and draws the list that Rust answers next", async () => {
    await openDatabase();
    const del = await mock("database_profile_delete", null);
    await mock("database_profiles", [tunnel]);
    await pickFromMenu("p1", "削除");
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    expect(await waitForCalls(del)).toEqual([{ id: "p1" }]);
    await waitForCount("#database-side-feed .database-item", 1);
    expect(await names()).toEqual(["Example tunnel"]);
  });

  it("shows the error of a failed delete and keeps the row", async () => {
    await openDatabase();
    const del = await mock("database_profile_delete", rejects("パスワードを削除できません"));
    await pickFromMenu("p1", "削除");
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    await waitForCalls(del);
    await expect($(CARD)).toHaveText("パスワードを削除できません");
    expect(await names()).toEqual(["Example direct", "Example tunnel"]);
  });

  it("drops the selection of a connection that is gone", async () => {
    await openDatabase();
    await mock("database_profile_delete", null);
    await mock("database_profiles", [tunnel]);
    await $('#database-side-feed [data-key="p1"]').click();
    await waitForCalls("database_connect");
    await pickFromMenu("p1", "削除");
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    await waitForCount("#database-side-feed .database-item", 1);
    await expect($('#database-side-feed [data-key="p2"]')).toHaveAttribute("aria-pressed", "false");
  });
});

describe("database: test the connection", () => {
  const probe = () => $("#database-form .database-edit-foot > button");
  const result = () => $("#database-test-result");

  it("has the button 接続をテスト at the left of the bottom row, before キャンセル and 保存, with nothing shown and nothing called before it is pressed", async () => {
    const test = await mock("database_test", "8.0.36");
    await openDatabase([]);
    await $("#database-add").click();
    expect(await textsOf("#database-form .database-edit-foot button")).toEqual(["接続をテスト", "キャンセル", "保存"]);
    await expect(probe()).toHaveAttribute("type", "button");
    await expect(result()).not.toBeDisplayed();
    expect(await callsOf(test)).toEqual([]);
  });

  it("sends the fields as typed and the typed password, shows the version as a status, and saves nothing and keeps the edit pane", async () => {
    await openDatabase([direct], still);
    const test = await mock("database_test", "8.0.36");
    const save = await mock("database_profile_save", databaseProfile("p3", "x"));
    await $("#database-add").click();
    await fillDirect();
    await field("password").setValue("secret");
    await probe().click();
    expect(await waitForCalls(test)).toEqual([{ profile: typed, password: "secret" }]);
    await expect(result()).toBeDisplayed();
    await expect(result()).toHaveText("MySQL 8.0.36");
    await expect(result()).toHaveElementClass("status");
    await expect(result()).toHaveElementClass("ok");
    await expect(result()).toHaveAttribute("role", "status");
    const inFoot = await browser.execute(() => {
      const foot = document.querySelector(".database-edit-foot")!.getBoundingClientRect();
      const probeRect = document.querySelector(".database-edit-foot > button")!.getBoundingClientRect();
      const resRect = document.getElementById("database-test-result")!.getBoundingClientRect();
      const actionsRect = document.querySelector(".database-edit-actions")!.getBoundingClientRect();
      return {
        inside: resRect.top >= foot.top && resRect.bottom <= foot.bottom,
        afterProbe: resRect.left >= probeRect.right,
        beforeActions: resRect.right <= actionsRect.left,
      };
    });
    expect(inFoot).toEqual({ inside: true, afterProbe: true, beforeActions: true });
    await expect($("#database-form")).toBeDisplayed();
    await expect($("#database-pane")).toBeDisplayed();
    await expect(probe()).toBeEnabled();
    expect(await count(CARDS)).toBe(0);
    expect(await callsOf(save)).toEqual([]);
    expect(await callsOf("database_profiles")).toEqual([null]);
  });

  it("tests the connection of an edit with its id and the fields as typed now, and an empty password for Rust to read the saved one", async () => {
    await openDatabase();
    const test = await mock("database_test", "5.7.44-log");
    await pickFromMenu("p2", "編集");
    await field("script").setValue("exec other-forward");
    await probe().click();
    expect(await waitForCalls(test)).toEqual([
      {
        profile: { id: "p2", name: "Example tunnel", username: "reader", script: "exec other-forward", dbHost: "db.internal.example.com", dbPort: 3306 },
        password: "",
      },
    ]);
    await expect(result()).toHaveText("MySQL 5.7.44-log");
  });

  it("tests a connection with no script with its host and port and an empty script", async () => {
    await openDatabase();
    const test = await mock("database_test", "8.0.36");
    await pickFromMenu("p1", "編集");
    await field("dbPort").setValue("3307");
    await probe().click();
    expect(await waitForCalls(test)).toEqual([
      { profile: { id: "p1", name: "Example direct", username: "reader", script: "", dbHost: "db.example.com", dbPort: 3307 }, password: "" },
    ]);
  });

  it("shows the error of a test as it is on a card, keeps the edit pane with no answer under the fields, and a second test shows the version", async () => {
    await openDatabase([]);
    const message = "接続のスクリプトが、準備ができる前に終了しました（終了コード 1）。標準エラーの最後の行: no route to host / connection refused";
    const test = await mock("database_test", rejects(message));
    await $("#database-add").click();
    await fillDirect();
    await probe().click();
    await waitForCalls(test);
    await waitForCard(message);
    await expect($(CARDS)).toHaveAttribute("role", "alert");
    await expect(result()).not.toBeDisplayed();
    await expect($("#database-form")).toBeDisplayed();
    await expect(probe()).toBeEnabled();
    const again = await mock("database_test", "8.4.0");
    await probe().click();
    await waitForCalls(again);
    await expect(result()).toHaveText("MySQL 8.4.0");
    await expect(result()).toHaveElementClass("ok");
  });

  it("keeps the button off and the old answer hidden while the test is on its way", async () => {
    await openDatabase([]);
    const test = await mock("database_test", "8.0.36");
    await $("#database-add").click();
    await fillDirect();
    await probe().click();
    await waitForCalls(test);
    await mock("database_test", holds);
    await probe().click();
    await waitForCalls("database_test");
    await expect(probe()).toBeDisabled();
    await expect(result()).not.toBeDisplayed();
    await release("database_test", rejects("MySQL へのログインに失敗しました。ユーザー名とパスワードを確かめてください: Access denied"));
    await expect(probe()).toBeEnabled();
    await waitForCard("MySQL へのログインに失敗しました。ユーザー名とパスワードを確かめてください: Access denied");
    await expect(result()).not.toBeDisplayed();
  });

  it("draws nothing when the edit pane was closed while the test was on its way, and a new one shows no answer", async () => {
    await openDatabase([]);
    const test = await mock("database_test", holds);
    await $("#database-add").click();
    await fillDirect();
    await probe().click();
    await waitForCalls(test);
    await browser.keys("Escape");
    await expect($("#database-form")).not.toExist();
    await release("database_test", "8.0.36");
    await $("#database-add").click();
    await expect(result()).not.toBeDisplayed();
    await expect(probe()).toBeEnabled();
  });
});

describe("database: tree", () => {
  const row = (key: string) => $(`#database-side-feed [data-key="${key}"]`);
  const dot = (id: string) => $(`#database-side-feed [data-key="${id}"] .database-dot`);
  const keys = () =>
    browser.execute(() => [...document.querySelectorAll("#database-side-feed .database-btn")].map((e) => e.getAttribute("data-key")));
  const notes = () => textsOf("#database-side-feed .database-note");
  const paneCells = () =>
    browser.execute(() => [...document.querySelectorAll("#database-work tbody tr")].map((tr) => [...tr.children].map((td) => td.textContent)));
  const tables = [databaseTable("orders"), databaseTable("users", { rows: "30", size: "16.0 KB", engine: "MyISAM" }), databaseTable("v_orders", { rows: "", size: "", engine: "" })];
  const lost = "MySQL との接続が切れました。もう一度開いてください: broken pipe";
  const columnWidths = (column: number) =>
    browser.execute((n) => [...document.querySelectorAll(`#database-work .database-grid tr > :nth-child(${n + 1})`)].map((c) => Math.round(c.getBoundingClientRect().width)), column);
  const dragGrip = (column: number, dx: number) =>
    browser
      .action("pointer")
      .move({ origin: $(`#database-work .database-grid thead th:nth-child(${column + 1}) .database-grip`) })
      .down()
      .move({ origin: "pointer", x: dx, y: 0 })
      .up()
      .perform();
  // `tr:first-child` alone would also take the first row of the body, the first child of its own parent, so the header and the last row are read by position. The colors go through a probe, which the computed style turns into rgb as it does for the borders.
  const lines = () =>
    browser.execute(() => {
      const paint = (name: string) => {
        const probe = document.createElement("div");
        probe.style.color = `var(${name})`;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      const border = (e: Element) => {
        const s = getComputedStyle(e);
        return [`${s.borderTopWidth} ${s.borderTopColor}`, `${s.borderRightWidth} ${s.borderRightColor}`, `${s.borderBottomWidth} ${s.borderBottomColor}`, `${s.borderLeftWidth} ${s.borderLeftColor}`];
      };
      const table = document.querySelector("#database-work .database-grid")!;
      const head = document.querySelector("#database-work .database-grid thead th:not(.rn)")!;
      const body = document.querySelector("#database-work .database-grid tbody tr:last-child td.database-cell")!;
      return {
        line: paint("--chip-line"),
        bar: paint("--bar"),
        table: border(table),
        cells: [...document.querySelectorAll("#database-work .database-grid thead tr > *, #database-work .database-grid tbody tr:last-child > *")].map(border),
        headBackground: getComputedStyle(head).backgroundColor,
        bodyBackground: getComputedStyle(body).backgroundColor,
        headColor: getComputedStyle(head).color,
        tableColor: getComputedStyle(table).color,
      };
    });
  const near = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);
  const hasBorderAndRuledLines = (all: Awaited<ReturnType<typeof lines>>) => {
    const one = `1px ${all.line}`;
    expect(all.table).toEqual([one, one, one, one]);
    for (const cell of all.cells) expect(cell).toEqual([one, one, one, one]);
    expect(all.headBackground).toBe(all.bar);
    expect(all.bodyBackground).not.toBe(all.bar);
    expect(all.headColor).toBe(all.tableColor);
  };

  async function openTree(shopTables = tables) {
    await openDatabase();
    await mock("database_connect", ["information_schema", "shop"]);
    await mock("database_tables", shopTables);
    await row("p1").click();
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 2);
  }

  it("opens a connection on a press, calls database_connect with its id and lists the databases under it with a green dot", async () => {
    await openDatabase();
    const connect = await mock("database_connect", ["information_schema", "shop"]);
    await row("p1").click();
    expect(await waitForCalls(connect)).toEqual([{ id: "p1" }]);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 2);
    expect(await keys()).toEqual(["p1", "p1/d/information_schema", "p1/d/shop", "p2"]);
    await expect(row("p1")).toHaveAttribute("aria-expanded", "true");
    await expect(row("p1")).toHaveAttribute("aria-pressed", "true");
    await expect(dot("p1")).toHaveAttribute("data-state", "connected");
    await expect(dot("p1")).toHaveAttribute("aria-label", "接続済み");
    await expect(dot("p2")).toHaveAttribute("data-state", "closed");
    expect(await notes()).toEqual([]);
    expect(await count("#database-work > *")).toBe(0);
  });

  it("shows 接続中… under the connection and an orange dot while it opens, and ignores a press meanwhile", async () => {
    await openDatabase();
    const connect = await mock("database_connect", holds);
    await row("p1").click();
    await waitForCalls(connect);
    await expect(dot("p1")).toHaveAttribute("data-state", "connecting");
    expect(await notes()).toEqual(["接続中…"]);
    await row("p1").click();
    expect(await callsOf(connect)).toHaveLength(1);
    await release("database_connect", ["shop"]);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
    await expect(dot("p1")).toHaveAttribute("data-state", "connected");
    expect(await notes()).toEqual([]);
  });

  it("shows the last line of the script's output under the connection while it opens, as text, and keeps 接続中… until the first line", async () => {
    await openDatabase();
    const connect = await mock("database_connect", holds);
    await row("p1").click();
    await waitForCalls(connect);
    expect(await notes()).toEqual(["接続中…"]);
    await emitEvent("database-script-output", { id: "p1", line: "Starting session" });
    await browser.waitUntil(async () => (await notes())[0] === "Starting session");
    expect(await notes()).toEqual(["Starting session"]);
    await emitEvent("database-script-output", { id: "p1", line: "<b>Port 3307</b> opened" });
    await browser.waitUntil(async () => (await notes())[0] === "<b>Port 3307</b> opened");
    expect(await notes()).toEqual(["<b>Port 3307</b> opened"]);
    expect(await count("#database-side-feed .database-note b")).toBe(0);
    await expect(dot("p1")).toHaveAttribute("data-state", "connecting");
    await browser.execute(() => {
      (document.querySelector("#database-side-feed .database-note") as HTMLElement & { kept?: boolean }).kept = true;
    });
    await emitEvent("database-script-output", { id: "p2", line: "of another connection" });
    await emitEvent("database-script-output", { id: "p1", line: "second" });
    await browser.waitUntil(async () => (await notes())[0] === "second");
    expect(await notes()).toEqual(["second"]);
    expect(await browser.execute(() => (document.querySelector("#database-side-feed .database-note") as HTMLElement & { kept?: boolean }).kept === true)).toBe(true);
    await release("database_connect", ["shop"]);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
    expect(await notes()).toEqual([]);
    await emitEvent("database-script-output", { id: "p1", line: "late" });
    await emitEvent("database-script-output", { id: "p2", line: "late" });
    expect(await notes()).toEqual([]);
  });

  it("shows the output of the script when a connection that the screen holds open is opened again, in place of 読み込み中…", async () => {
    await openDatabase();
    await mock("database_connect", ["shop"]);
    await row("p1").click();
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
    await row("p1").click();
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
    const again = await mock("database_connect", holds);
    await row("p1").click();
    await waitForCalls(again);
    expect(await notes()).toEqual(["読み込み中…"]);
    await emitEvent("database-script-output", { id: "p1", line: "Starting session" });
    await browser.waitUntil(async () => (await notes())[0] === "Starting session");
    expect(await notes()).toEqual(["Starting session"]);
    await release("database_connect", ["shop"]);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
    expect(await notes()).toEqual([]);
    await emitEvent("database-script-output", { id: "p1", line: "late" });
    expect(await notes()).toEqual([]);
  });

  it("drops the output of the script when the opening fails, and shows the error on a card", async () => {
    await openDatabase();
    const message = "接続のスクリプトが、準備ができる前に終了しました（終了コード 1）。標準エラーの最後の行: aws login required";
    const connect = await mock("database_connect", holds);
    await row("p1").click();
    await waitForCalls(connect);
    await emitEvent("database-script-output", { id: "p1", line: "aws login required" });
    await browser.waitUntil(async () => (await notes())[0] === "aws login required");
    await release("database_connect", rejects(message));
    await waitForCard(message);
    expect(await notes()).toEqual([]);
    const again = await mock("database_connect", holds);
    await row("p1").click();
    await waitForCalls(again);
    expect(await notes()).toEqual(["接続中…"]);
    expect(await count(CARDS)).toBe(0);
    await release("database_connect", ["shop"]);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
  });

  it("shows the error of a connection that cannot be opened on a card, with a gray dot, and opens again on the next press", async () => {
    await openDatabase();
    const message = "接続のスクリプトが、準備ができる前に終了しました（終了コード 1）。標準エラーの最後の行: aws login required";
    const connect = await mock("database_connect", rejects(message));
    await row("p1").click();
    await waitForCalls(connect);
    await waitForCard(message);
    expect(await count(CARDS)).toBe(1);
    await expect($(CARDS)).toHaveAttribute("role", "alert");
    expect(await notes()).toEqual([]);
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
    expect(await keys()).toEqual(["p1", "p2"]);
    const again = await mock("database_connect", ["shop"]);
    await row("p1").click();
    expect(await waitForCalls(again)).toEqual([{ id: "p1" }]);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
    expect(await notes()).toEqual([]);
    expect(await count(CARDS)).toBe(0);
    await expect(dot("p1")).toHaveAttribute("data-state", "connected");
  });

  it("closes the card of the error of a connection with its ×, calls nothing, and reads again on the next press", async () => {
    await openDatabase();
    const message = "接続のスクリプトが、準備ができる前に終了しました（終了コード 1）。標準エラーの最後の行: aws login required";
    const connect = await mock("database_connect", rejects(message));
    const disconnect = await mock("database_disconnect", null);
    await row("p1").click();
    await waitForCalls(connect);
    await waitForCard(message);
    expect(await count("#database-side-feed .database-note button")).toBe(0);
    await $(`${CARDS} .error-card-close`).click();
    await browser.waitUntil(async () => (await count(CARDS)) === 0);
    expect(await notes()).toEqual([]);
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
    expect(await keys()).toEqual(["p1", "p2"]);
    expect(await callsOf(connect)).toHaveLength(1);
    expect(await callsOf(disconnect)).toHaveLength(0);
    const again = await mock("database_connect", ["shop"]);
    await row("p1").click();
    expect(await waitForCalls(again)).toEqual([{ id: "p1" }]);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
    await expect(dot("p1")).toHaveAttribute("data-state", "connected");
  });

  it("closes the card of the error of a read of tables with its ×, keeps the connection open, and reads again on the next press", async () => {
    await openTree();
    const message = "MySQL がエラーを返しました (1142): SELECT command denied";
    const [read, disconnect] = await mocks({ database_tables: rejects(message), database_disconnect: null, database_connections: ["p1"] });
    await row("p1/d/shop").click();
    await waitForCalls(read);
    await waitForCard(message);
    expect(await notes()).toEqual([]);
    await $(`${CARDS} .error-card-close`).click();
    await browser.waitUntil(async () => (await count(CARDS)) === 0);
    expect(await notes()).toEqual([]);
    await expect(dot("p1")).toHaveAttribute("data-state", "connected");
    expect(await callsOf(read)).toHaveLength(1);
    expect(await callsOf(disconnect)).toHaveLength(0);
    const again = await mock("database_tables", tables);
    await row("p1/d/shop").click();
    await waitForCalls(again);
    await waitForCount("#database-work tbody tr", 3);
    expect(await notes()).toEqual([]);
  });

  it("closes the tree on a second press and keeps the connection, and reads again when it is opened once more", async () => {
    await openTree();
    await row("p1").click();
    expect(await keys()).toEqual(["p1", "p2"]);
    await expect(row("p1")).toHaveAttribute("aria-expanded", "false");
    await expect(dot("p1")).toHaveAttribute("data-state", "connected");
    expect(await callsOf("database_connect")).toHaveLength(1);
    await row("p1").click();
    await waitForCalls("database_connect", 2);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 2);
  });

  it("opens a database on a press: database_tables with the id and the name, its tables under it, and the table list at the right", async () => {
    await openTree();
    const read = await mock("database_tables", tables);
    await row("p1/d/shop").click();
    expect(await waitForCalls(read)).toEqual([{ id: "p1", database: "shop" }]);
    await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 3);
    expect(await keys()).toEqual(["p1", "p1/d/information_schema", "p1/d/shop", "p1/d/shop/t/orders", "p1/d/shop/t/users", "p1/d/shop/t/v_orders", "p2"]);
    await expect(row("p1/d/shop")).toHaveAttribute("aria-expanded", "true");
    await expect(row("p1/d/shop")).toHaveAttribute("aria-pressed", "true");
    await expect(row("p1")).toHaveAttribute("aria-pressed", "false");
    await expect($("#database-work h3")).toHaveText("shop");
    expect(await textsOf("#database-work thead th")).toEqual(["名前", "行数（概算）", "サイズ", "エンジン"]);
    expect(await paneCells()).toEqual([
      ["orders", "1,200", "1.5 MB", "InnoDB"],
      ["users", "30", "16.0 KB", "MyISAM"],
      ["v_orders", "", "", ""],
    ]);
  });

  it("shows 読み込み中… under the database and in the work pane while its tables are read", async () => {
    await openTree();
    const read = await mock("database_tables", holds);
    await row("p1/d/shop").click();
    await waitForCalls(read);
    expect(await notes()).toEqual(["読み込み中…"]);
    expect(await textsOf("#database-work .database-note")).toEqual(["読み込み中…"]);
    await expect($("#database-work h3")).toHaveText("shop");
    await row("p1/d/shop").click();
    expect(await callsOf(read)).toHaveLength(1);
    await release("database_tables", tables);
    await waitForCount("#database-work tbody tr", 3);
    expect(await notes()).toEqual([]);
    expect(await count("#database-work .database-note")).toBe(0);
  });

  it("shows the error of a read of tables on a card, keeps the connection, and reads again on the next press", async () => {
    await openTree();
    const message = "MySQL がエラーを返しました (1142): SELECT command denied";
    const read = await mock("database_tables", rejects(message));
    await mock("database_connections", ["p1"]);
    await row("p1/d/shop").click();
    await waitForCalls(read);
    await waitForCard(message);
    expect(await notes()).toEqual([]);
    expect(await count("#database-work table")).toBe(0);
    await expect(dot("p1")).toHaveAttribute("data-state", "connected");
    await expect(row("p1/d/shop")).toHaveAttribute("aria-expanded", "true");
    const again = await mock("database_tables", tables);
    await row("p1/d/shop").click();
    await waitForCalls(again);
    await waitForCount("#database-work tbody tr", 3);
    expect(await notes()).toEqual([]);
  });

  it("closes the tree of a connection that the read shows lost, and says why on a card", async () => {
    await openTree();
    const read = await mock("database_tables", rejects(lost));
    await mock("database_connections", []);
    await row("p1/d/shop").click();
    await waitForCalls(read);
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
    await waitForCard(lost);
    expect(await notes()).toEqual([]);
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
    expect(await count("#database-work > *")).toBe(0);
    await expect(row("p1")).toHaveAttribute("aria-pressed", "true");
  });

  it("closes a database on a second press, keeps its table list at the right, and reads again when it is opened once more", async () => {
    await openTree();
    await row("p1/d/shop").click();
    await waitForCount("#database-work tbody tr", 3);
    await row("p1/d/shop").click();
    await expect(row("p1/d/shop")).toHaveAttribute("aria-expanded", "false");
    expect(await count('#database-side-feed [data-key^="p1/d/shop/t/"]')).toBe(0);
    expect(await count("#database-work tbody tr")).toBe(3);
    expect(await callsOf("database_tables")).toHaveLength(1);
    await row("p1/d/shop").click();
    await waitForCalls("database_tables", 2);
    await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 3);
  });

  describe("records of a table", () => {
    const num = (text: string) => databaseCell(text, "number");
    const bin = (text: string) => databaseCell(text, "binary");
    const long = `${"x".repeat(200)}…`;
    const columns = ["id", "name", "note", "avatar", "deleted_at", "price"];
    const page0 = databaseRecords(
      columns,
      [
        [num("1"), databaseCell("Alice"), databaseCell(long), bin("バイナリ 16 B"), databaseNull, num("12.50")],
        [num("2"), databaseCell("Bob"), databaseCell("注文メモ"), databaseNull, databaseCell("2024-01-02 03:04:05"), num("0.00")],
      ],
      { hasMore: true, estimate: 1200, summary: "1–2 行目 / 約 1,200 行", lastPage: 11, pages: "/ 約 12", tsv: "id\tname\n1\tAlice\n2\tBob" },
    );
    const page1 = databaseRecords(columns, [[num("3"), databaseCell("Carol"), databaseCell(""), bin("バイナリ 1.5 KB"), databaseNull, num("1.00")]], {
      page: 1,
      estimate: 1200,
      summary: "3–3 行目 / 約 1,200 行",
      lastPage: 11,
      pages: "/ 約 12",
      tsv: "id\tname\n3\tCarol",
    });
    // `estimate` is the one of the page that is shown (none before a first page): Rust reads it with the page 0 only.
    const read = (page: number, estimate: number | null = null) => ({ id: "p1", database: "shop", table: "users", page, estimate });
    const grid = () =>
      browser.execute(() => [...document.querySelectorAll("#database-work .database-grid tbody tr")].map((tr) => [...tr.querySelectorAll("td.database-cell")].map((td) => td.textContent)));
    const button = (key: string) => $(`#database-work [data-key="${key}"]`);
    const pageInput = () => $("#database-work .database-pager input");
    async function typePage(text: string) {
      await pageInput().setValue(text);
      await browser.keys("Enter");
    }

    async function openTable(first = page0) {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 3);
      const command = await mock("database_records", first);
      await row("p1/d/shop/t/users").click();
      await waitForCalls(command);
      await expect($("#database-work .database-range")).toHaveText(first.summary);
      return command;
    }

    it("selects a table on a press and calls database_records with the id, the database, the table and the page 0", async () => {
      const command = await openTable();
      expect(await callsOf(command)).toEqual([read(0)]);
      await expect(row("p1/d/shop/t/users")).toHaveAttribute("aria-pressed", "true");
      await expect(row("p1/d/shop")).toHaveAttribute("aria-pressed", "false");
      expect(await callsOf("database_tables")).toHaveLength(1);
      await expect($("#database-work h3")).toHaveText("shop.users");
    });

    it("opens the records on a press on a row of the table list, as the row of the tree does", async () => {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 3);
      const command = await mock("database_records", page0);
      await $('#database-work [data-key="table-users"]').click();
      expect(await waitForCalls(command)).toEqual([read(0)]);
      await expect($("#database-work h3")).toHaveText("shop.users");
      await expect(row("p1/d/shop/t/users")).toHaveAttribute("aria-pressed", "true");
      await expect(row("p1/d/shop")).toHaveAttribute("aria-pressed", "false");
      expect(await count("#database-work table.database-tables")).toBe(0);
      expect(await textsOf("#database-work [role='tab']")).toEqual(["レコード", "構造"]);
    });

    it("opens the records on Enter on a row of the table list, a row that takes the focus", async () => {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 3);
      const command = await mock("database_records", page0);
      const focused = await browser.execute(() => {
        const tr = document.querySelector<HTMLElement>('#database-work [data-key="table-orders"]')!;
        tr.focus();
        return [document.activeElement === tr, getComputedStyle(tr).cursor];
      });
      expect(focused).toEqual([true, "pointer"]);
      await browser.keys("Enter");
      expect(await waitForCalls(command)).toEqual([{ ...read(0), table: "orders" }]);
      await expect($("#database-work h3")).toHaveText("shop.orders");
      await expect(row("p1/d/shop/t/orders")).toHaveAttribute("aria-pressed", "true");
    });

    it("draws the tab レコード, selected, in place of the table list", async () => {
      await openTable();
      expect(await textsOf("#database-work [role='tab']")).toEqual(["レコード", "構造"]);
      await expect($("#database-work [role='tab'][aria-selected='true']")).toHaveText("レコード");
      expect(await count("#database-work table.database-tables")).toBe(0);
    });

    it("draws the columns and the values as Rust gave them: NULL, binary and a long text", async () => {
      await openTable();
      expect(await textsOf("#database-work .database-grid thead th:not(.rn)")).toEqual(columns);
      expect(await textsOf("#database-work .database-grid thead th.rn")).toEqual([""]);
      expect(await count("#database-work .database-grid thead th.rn .database-grip")).toBe(0);
      expect(await textsOf("#database-work .database-grid tbody td.rn")).toEqual(["1", "2"]);
      expect(await grid()).toEqual([
        ["1", "Alice", long, "バイナリ 16 B", "NULL", "12.50"],
        ["2", "Bob", "注文メモ", "NULL", "2024-01-02 03:04:05", "0.00"],
      ]);
      const kinds = await browser.execute(() =>
        [...document.querySelectorAll("#database-work .database-grid tbody tr")].map((tr) => [...tr.querySelectorAll("td.database-cell")].map((td) => (td as HTMLElement).dataset.kind)),
      );
      expect(kinds).toEqual([
        ["number", "text", "text", "binary", "null", "number"],
        ["number", "text", "text", "null", "text", "number"],
      ]);
    });

    it("cuts a long text in the cell by its width, with the text as its title, and puts a number at the right", async () => {
      await openTable();
      const note = $("#database-work .database-grid tbody tr:first-child td:nth-child(4)");
      await expect(note).toHaveAttribute("title", long);
      expect((await note.getSize("width")) as number).toBeLessThan(400);
      const style = await browser.execute(() => ({
        overflow: getComputedStyle(document.querySelector("#database-work .database-grid tbody tr td:nth-child(4)")!).textOverflow,
        align: getComputedStyle(document.querySelector("#database-work .database-grid tbody tr td:nth-child(7)")!).textAlign,
      }));
      expect(style).toEqual({ overflow: "ellipsis", align: "right" });
    });

    it("draws a border around the grid, a ruled line between every two cells, the ground of the header and a grip in each header", async () => {
      await openTable();
      hasBorderAndRuledLines(await lines());
      expect(await count("#database-work .database-grid thead .database-grip")).toBe(columns.length);
    });

    it("changes the width of a column by dragging its grip, with no upper limit of 320 px and a lower limit, and leaves the other columns", async () => {
      await openTable();
      const before = await columnWidths(3);
      const others = [await columnWidths(1), await columnWidths(2), await columnWidths(4)];
      near(before[0], before[1]);
      await dragGrip(3, 200);
      const wider = await columnWidths(3);
      for (const w of wider) near(w, before[0] + 200);
      expect(wider[0]).toBeGreaterThan(400);
      expect([await columnWidths(1), await columnWidths(2), await columnWidths(4)]).toEqual(others);
      await dragGrip(3, -wider[0]);
      for (const w of await columnWidths(3)) near(w, 48);
      await expect($("#database-work .database-grid tbody tr:first-child td:nth-child(4)")).toHaveAttribute("title", long);
    });

    it("keeps the widths of the table on the next page, on the other tabs and when the table is pressed again, and draws another table with its own widths", async () => {
      await openTable();
      const before = await columnWidths(3);
      await dragGrip(3, 120);
      const sized = await columnWidths(3);
      near(sized[0], before[0] + 120);
      await mock("database_records", page1);
      await button("next").click();
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      expect(await columnWidths(3)).toEqual([sized[0], sized[0]]);
      await mock("database_structure", databaseStructure([databaseColumn("id", "bigint")]));
      await $('#database-work [data-tab="structure"]').click();
      await expect($("#database-work .database-structure")).toExist();
      await $('#database-work [data-tab="records"]').click();
      expect(await columnWidths(3)).toEqual([sized[0], sized[0]]);
      const other = await mock("database_records", page0);
      await row("p1/d/shop/t/orders").click();
      await waitForCalls(other);
      await expect($("#database-work h3")).toHaveText("shop.orders");
      await expect($("#database-work .database-grid")).toExist();
      expect((await columnWidths(3))[0]).toBeLessThan(sized[0]);
      await mock("database_records", page0);
      await row("p1/d/shop/t/users").click();
      await expect($("#database-work h3")).toHaveText("shop.users");
      await waitForCount("#database-work .database-grid tbody tr", 2);
      expect(await columnWidths(3)).toEqual([sized[0], sized[0], sized[0]]);
    });

    it("has the range and the estimated rows under the table, with the first and the previous page off on the first page and the next and the last on", async () => {
      await openTable();
      await expect($("#database-work .database-range")).toHaveText("1–2 行目 / 約 1,200 行");
      const labels = await browser.execute(() => [...document.querySelectorAll("#database-work .database-pager button")].map((b) => [b.getAttribute("aria-label"), b.textContent]));
      expect(labels).toEqual([
        ["再読み込み", ""],
        ["一覧をコピー", ""],
        ["行を追加", ""],
        ["選んだ行を削除", ""],
        ["変更を確定", ""],
        ["変更を取り消す", ""],
        ["最初のページ", ""],
        ["前のページ", ""],
        ["次のページ", ""],
        ["最後のページ", ""],
      ]);
      await expect(button("first")).toBeDisabled();
      await expect(button("prev")).toBeDisabled();
      await expect(button("next")).toBeEnabled();
      await expect(button("last")).toBeEnabled();
      await expect(button("reload")).toBeEnabled();
    });

    it("puts the reload, the copy and the range at the left of the footer and the page buttons, the number and the pages at the right, the buttons having an icon", async () => {
      await openTable();
      const order = await browser.execute(() => [...document.querySelectorAll("#database-work .database-pager > *, #database-work .database-pager-nav > *")].map((n) => (n as HTMLElement).dataset.key ?? n.className));
      expect(order).toEqual(["reload", "copy", "add", "remove", "apply", "revert", "database-range", "database-pager-nav", "first", "prev", "page", "database-pages", "next", "last"]);
      const places = await browser.execute(() => {
        const left = (key: string) => document.querySelector(`#database-work [data-key="${key}"]`)!.getBoundingClientRect().left;
        const range = document.querySelector("#database-work .database-range")!.getBoundingClientRect();
        const svgs = (key: string) => document.querySelectorAll(`#database-work [data-key="${key}"] svg`).length;
        return { reload: left("reload") < left("copy"), copy: left("copy") < range.left, first: left("first") > range.right, svg: [svgs("reload"), svgs("copy")] };
      });
      expect(places).toEqual({ reload: true, copy: true, first: true, svg: [1, 1] });
    });

    it("has the page number and the pages from the estimate beside the number", async () => {
      await openTable();
      await expect(pageInput()).toHaveValue("1");
      await expect($("#database-work .database-pages")).toHaveText("/ 約 12");
      await mock("database_records", page1);
      await button("next").click();
      await expect(pageInput()).toHaveValue("2");
      await expect($("#database-work .database-pages")).toHaveText("/ 約 12");
    });

    it("draws no pages and has the last page off for a table with no estimate", async () => {
      await openTable(databaseRecords(columns, [[num("1"), databaseCell("A"), databaseCell(""), bin("バイナリ 1 B"), databaseNull, num("1")]], { hasMore: true }));
      await expect($("#database-work .database-pages")).toHaveText("");
      await expect(button("last")).toBeDisabled();
      await expect(button("next")).toBeEnabled();
    });

    it("reads the first page with the first-page button and the last page that Rust gave with the last-page button", async () => {
      await openTable();
      const last = await mock("database_records", { ...page1, page: 11, summary: "1,101–1,101 行目 / 約 1,200 行" });
      await button("last").click();
      expect(await waitForCalls(last)).toEqual([read(11, 1200)]);
      await expect($("#database-work .database-range")).toHaveText("1,101–1,101 行目 / 約 1,200 行");
      await expect(pageInput()).toHaveValue("12");
      await expect(button("last")).toBeDisabled();
      await expect(button("first")).toBeEnabled();
      const first = await mock("database_records", page0);
      await button("first").click();
      expect(await waitForCalls(first)).toEqual([read(0, 1200)]);
      await expect($("#database-work .database-range")).toHaveText("1–2 行目 / 約 1,200 行");
      await expect(pageInput()).toHaveValue("1");
    });

    it("sends the text typed in the page field on Enter, for Rust to name the page, with the estimate the page holds", async () => {
      await openTable();
      const typed = await mock("database_records", page1);
      await typePage("2");
      expect(await waitForCalls(typed)).toEqual([{ ...read(0, 1200), typed: "2" }]);
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      await expect(pageInput()).toHaveValue("2");
    });

    it("sends a text that is not a page number as it is, and draws the page Rust answers", async () => {
      await openTable();
      await mock("database_records", page1);
      await button("next").click();
      await expect(pageInput()).toHaveValue("2");
      const typed = await mock("database_records", page0);
      await typePage("abc");
      expect(await waitForCalls(typed)).toEqual([{ ...read(1, 1200), typed: "abc" }]);
      await expect($("#database-work .database-range")).toHaveText("1–2 行目 / 約 1,200 行");
      await expect(pageInput()).toHaveValue("1");
    });

    it("sends nothing before Enter is pressed in the page field", async () => {
      await openTable();
      const typed = await mock("database_records", page1);
      await pageInput().setValue("2");
      expect(await callsOf(typed)).toEqual([]);
    });

    it("keeps the page field read only while a page is read, and sends nothing on Enter then", async () => {
      await openTable();
      const wait = await mock("database_records", holds);
      await typePage("2");
      await waitForCalls(wait);
      await expect($("#database-work .database-range")).toHaveText("読み込み中…");
      await expect(pageInput()).toHaveAttribute("readonly");
      for (const key of ["first", "prev", "next", "last", "reload"]) await expect(button(key)).toBeDisabled();
      await browser.keys("Enter");
      expect(await callsOf(wait)).toHaveLength(1);
      await release("database_records", page1);
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      await expect(pageInput()).not.toHaveAttribute("readonly");
    });

    it("reads the next page with 次へ and the page before with 前へ", async () => {
      await openTable();
      const next = await mock("database_records", page1);
      await button("next").click();
      expect(await waitForCalls(next)).toEqual([read(1, 1200)]);
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      expect(await grid()).toEqual([["3", "Carol", "", "バイナリ 1.5 KB", "NULL", "1.00"]]);
      await expect(button("prev")).toBeEnabled();
      await expect(button("next")).toBeDisabled();
      const back = await mock("database_records", page0);
      await button("prev").click();
      expect(await waitForCalls(back)).toEqual([read(0, 1200)]);
      await expect($("#database-work .database-range")).toHaveText("1–2 行目 / 約 1,200 行");
      await expect(button("prev")).toBeDisabled();
    });

    it("reads the page that is shown again with 再読み込み, and draws what Rust answers now", async () => {
      await openTable();
      await mock("database_records", page1);
      await button("next").click();
      await waitForCalls("database_records");
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      const changed = databaseRecords(columns, [[num("3"), databaseCell("Carol B"), databaseCell(""), bin("バイナリ 4 B"), databaseNull, num("2.00")]], { page: 1, estimate: 1200, summary: "3–3 行目" });
      const again = await mock("database_records", changed);
      await button("reload").click();
      expect(await waitForCalls(again)).toEqual([read(1, 1200)]);
      await expect($("#database-work .database-range")).toHaveText("3–3 行目");
      expect(await grid()).toEqual([["3", "Carol B", "", "バイナリ 4 B", "NULL", "2.00"]]);
    });

    it("reads the first page again when the table is pressed once more", async () => {
      await openTable();
      await mock("database_records", page1);
      await button("next").click();
      await waitForCalls("database_records");
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      const again = await mock("database_records", page0);
      await row("p1/d/shop/t/users").click();
      expect(await waitForCalls(again)).toEqual([read(0, 1200)]);
      await expect($("#database-work .database-range")).toHaveText("1–2 行目 / 約 1,200 行");
    });

    it("shows 読み込み中… under the table with the buttons off and the page kept while the next one is read", async () => {
      await openTable();
      const wait = await mock("database_records", holds);
      await button("next").click();
      await waitForCalls(wait);
      await expect($("#database-work .database-range")).toHaveText("読み込み中…");
      for (const key of ["first", "prev", "next", "last", "reload", "copy"]) await expect(button(key)).toBeDisabled();
      expect(await count("#database-work .database-grid tbody tr")).toBe(2);
      await release("database_records", page1);
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      expect(await count("#database-work .database-grid tbody tr")).toBe(1);
      expect(await callsOf(wait)).toHaveLength(1);
    });

    it("does not build the grid again when only the footer changes: the same table stays while the next page is read", async () => {
      await openTable();
      await browser.execute(() => {
        (document.querySelector("#database-work .database-grid") as HTMLElement & { kept?: boolean }).kept = true;
      });
      await mock("database_records", holds);
      await button("next").click();
      await expect($("#database-work .database-range")).toHaveText("読み込み中…");
      const kept = () => browser.execute(() => (document.querySelector("#database-work .database-grid") as (HTMLElement & { kept?: boolean }) | null)?.kept === true);
      expect(await kept()).toBe(true);
      await release("database_records", page1);
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      expect(await kept()).toBe(false);
    });

    it("draws only the range for a table with no row", async () => {
      await openTable(databaseRecords([], []));
      await expect($("#database-work .database-range")).toHaveText("0 行");
      expect(await count("#database-work .database-grid")).toBe(0);
      await expect(button("prev")).toBeDisabled();
      await expect(button("next")).toBeDisabled();
      await expect(button("last")).toBeDisabled();
      await expect(button("reload")).toBeEnabled();
      await expect(button("copy")).toBeDisabled();
    });

    it("shows the error of a read on a card, drops the page, and 再読み込み reads it again", async () => {
      await openTable();
      const message = "MySQL がエラーを返しました (1142): SELECT command denied";
      await mock("database_records", rejects(message));
      await mock("database_connections", ["p1"]);
      await button("next").click();
      await waitForCalls("database_records");
      await waitForCard(message);
      expect(await count("#database-work .database-note")).toBe(0);
      expect(await count("#database-work .database-grid")).toBe(0);
      await expect(button("next")).toBeDisabled();
      await expect(button("last")).toBeDisabled();
      await expect(button("reload")).toBeEnabled();
      await expect(button("copy")).toBeDisabled();
      await expect(dot("p1")).toHaveAttribute("data-state", "connected");
      const again = await mock("database_records", page1);
      await button("reload").click();
      expect(await waitForCalls(again)).toEqual([read(1)]);
      await expect($("#database-work .database-range")).toHaveText("3–3 行目 / 約 1,200 行");
      await waitForCount(CARDS, 0);
    });

    it("closes the tree of a connection that the read shows lost, and says why on a card", async () => {
      await openTable();
      await mock("database_records", rejects(lost));
      await mock("database_connections", []);
      await button("reload").click();
      await waitForCalls("database_records");
      await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
      await waitForCard(lost);
      expect(await notes()).toEqual([]);
      await expect(dot("p1")).toHaveAttribute("data-state", "closed");
      expect(await count("#database-work > *")).toBe(0);
    });

    it("copies the page that is shown as Rust made it, and says so, and copies the next page when it is shown", async () => {
      await openTable();
      await stubClipboard();
      await expect(button("copy")).toBeEnabled();
      await button("copy").click();
      await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the clipboard was never written" });
      expect(await copiedTexts()).toEqual([page0.tsv]);
      await expect($(".toast")).toHaveText(expect.stringContaining("一覧をコピーしました"));
      await mock("database_records", page1);
      await button("next").click();
      await expect($("#database-work .database-range")).toHaveText(page1.summary);
      await button("copy").click();
      await browser.waitUntil(async () => (await copiedTexts()).length === 2, { timeoutMsg: "the clipboard was never written" });
      expect(await copiedTexts()).toEqual([page0.tsv, page1.tsv]);
    });

    it("calls no command to copy, and shows the error of a clipboard that refuses", async () => {
      await openTable();
      const command = await mock("database_records", page0);
      await browser.execute(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => Promise.reject(new Error("denied")) } });
      });
      await button("copy").click();
      await expect($(CARD)).toHaveText(expect.stringContaining("denied"));
      await expect($(".toast")).not.toBeDisplayed();
      expect(await callsOf(command)).toEqual([]);
    });

    it("has no control that changes a row but the four of D-10, and the page field is the only input while no cell is rewritten: the tabs, the reload, the copy, the four buttons of D-10 and the four page buttons", async () => {
      await openTable();
      expect(await textsOf("#database-work button")).toEqual(["レコード", "構造", "", "", "", "", "", "", "", "", "", ""]);
      expect(await count("#database-work input")).toBe(1);
      expect(await count("#database-work textarea, #database-work [contenteditable]")).toBe(0);
      await $("#database-work .database-grid tbody tr:first-child td:nth-child(3)").doubleClick();
      expect(await count("#database-work input")).toBe(1);
      expect(await count("#database-work textarea, #database-work [contenteditable]")).toBe(0);
    });

    describe("edit the records", () => {
      const edits = databaseRecords(
        ["id", "name", "note", "avatar"],
        [
          [num("1"), databaseCell("Alice"), databaseCell(long), bin("バイナリ 16 B")],
          [num("2"), databaseCell("Bob"), databaseNull, bin("バイナリ 1 B")],
          [num("3"), databaseCell("Carol"), databaseCell("memo"), bin("バイナリ 1 B")],
        ],
        {
          key: ["id"],
          hasMore: true,
          estimate: 1200,
          lastPage: 11,
          pages: "/ 約 12",
          summary: "1–3 行目 / 約 1,200 行",
          edits: [
            { canChange: true, cells: [true, true, false, false] },
            { canChange: true, cells: [true, true, true, false] },
            { canChange: false, cells: [false, true, true, false] },
          ],
        },
      );
      const fresh = databaseRecords(["id", "name"], [[num("10"), databaseCell("Alicia")]], { key: ["id"], summary: "1–1 行目" });
      const cell = (r: number, c: number) => $(`#database-work .database-grid tbody tr:nth-child(${r}) td:nth-child(${c + 1})`);
      const field = () => $("#database-work .database-cell input");
      const changes = () => $("#database-work .database-changes");
      const popup = () => $('.pop[role="alertdialog"]');
      const colorOf = (r: number, c: number) => browser.execute((rr, cc) => getComputedStyle(document.querySelector(`#database-work .database-grid tbody tr:nth-child(${rr}) td:nth-child(${cc + 1})`)!).color, r, c);
      // The page's own double press on a cell, as the other specs press twice: the driver's double click reaches no cell of WKWebView with a dblclick (the cells of the first spec below stay the same elements and no field opens), so a press is the driver's and the second is the page's.
      const doublePress = (r: number, c: number) =>
        browser.execute(
          (rr, cc, once) => {
            if (!window.__e2e_once__(once)) return;
            document.querySelector(`#database-work .database-grid tbody tr:nth-child(${rr}) td:nth-child(${cc + 1})`)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
          },
          r,
          c,
          onceId(),
        );
      async function startEdit(r: number, c: number) {
        await doublePress(r, c);
        await field().waitForExist();
      }
      async function rewrite(r: number, c: number, text: string) {
        await startEdit(r, c);
        await field().setValue(text);
        await browser.keys("Enter");
      }
      async function openEdits() {
        const calls = await openTable(edits);
        const apply = await mock("database_apply", { inserted: 0, updated: 1, deleted: 1 });
        return { calls, apply };
      }

      it("keeps the rows and the cells in place when a row is pressed, so that a double press after it reaches the cell and opens its field", async () => {
        await openEdits();
        await browser.execute(() => {
          for (const td of document.querySelectorAll("#database-work .database-grid td")) (td as HTMLElement & { kept?: boolean }).kept = true;
        });
        await cell(1, 2).click();
        await expect($("#database-work tbody tr:nth-child(1)")).toHaveElementClass("selected");
        expect(await browser.execute(() => [...document.querySelectorAll("#database-work .database-grid td")].every((td) => (td as HTMLElement & { kept?: boolean }).kept === true))).toBe(true);
        await doublePress(1, 2);
        await field().waitForExist();
        expect(await field().getValue()).toBe("Alice");
        await expect($("#database-work tbody tr:nth-child(1)")).toHaveElementClass("selected");
      });

      it("opens no second field on a double press inside the field that is open, so that the cell keeps its text", async () => {
        await openEdits();
        await startEdit(1, 2);
        await field().setValue("Alicia");
        await browser.execute(
          (once) => {
            if (!window.__e2e_once__(once)) return;
            document.querySelector("#database-work .database-cell input")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
          },
          onceId(),
        );
        expect(await count("#database-work .database-cell input")).toBe(1);
        expect(await field().getValue()).toBe("Alicia");
        await browser.keys("Escape");
        await expect(cell(1, 2)).toHaveText("Alice");
      });

      it("keeps the field that is open, with the focus, when something else draws the pane", async () => {
        await openEdits();
        await startEdit(1, 2);
        await field().setValue("Alicia");
        await browser.execute(() => document.querySelector<HTMLElement>("#database-work tbody tr:nth-child(2) td:first-child")!.click());
        await expect($("#database-work tbody tr:nth-child(2)")).toHaveElementClass("selected");
        expect(await count("#database-work .database-cell input")).toBe(1);
        expect(await browser.execute(() => document.activeElement === document.querySelector("#database-work .database-cell input"))).toBe(true);
        expect(await field().getValue()).toBe("Alicia");
        await browser.keys("Enter");
        await expect(cell(1, 2)).toHaveText("Alicia");
        await expect(changes()).toHaveText("変更 1 件");
      });

      it("has − ✓ ✗ after the copy and the number of changes after the range, with the three off before anything is gathered", async () => {
        await openEdits();
        await expect(button("remove")).toBeDisabled();
        await expect(button("apply")).toBeDisabled();
        await expect(button("revert")).toBeDisabled();
        await expect(changes()).not.toExist();
        await cell(2, 1).click();
        await expect(button("remove")).toBeEnabled();
        await rewrite(1, 2, "Alicia");
        await expect(changes()).toHaveText("変更 1 件");
        const order = await browser.execute(() => [...document.querySelectorAll("#database-work .database-pager > *")].map((n) => (n as HTMLElement).dataset.key ?? n.className));
        expect(order).toEqual(["reload", "copy", "add", "remove", "apply", "revert", "database-range", "database-changes", "database-pager-nav"]);
        const places = await browser.execute(() => {
          const left = (q: string) => document.querySelector(q)!.getBoundingClientRect().left;
          return [left('#database-work [data-key="copy"]') < left('#database-work [data-key="remove"]'), left("#database-work .database-range") < left("#database-work .database-changes"), left("#database-work .database-changes") < left("#database-work .database-pager-nav")];
        });
        expect(places).toEqual([true, true, true]);
      });

      it("turns a cell into a field with its text on a double press, keeps the new text on Enter in another color, and sends nothing", async () => {
        const { apply } = await openEdits();
        const before = await colorOf(1, 2);
        await startEdit(1, 2);
        expect(await field().getValue()).toBe("Alice");
        await field().setValue("Alicia");
        await browser.keys("Enter");
        await expect(cell(1, 2)).toHaveText("Alicia");
        await expect(cell(1, 2)).toHaveElementClass("changed");
        expect(await colorOf(1, 2)).not.toBe(before);
        expect(await colorOf(1, 3)).toBe(before);
        expect(await count("#database-work .database-cell input")).toBe(0);
        await expect(changes()).toHaveText("変更 1 件");
        expect(await callsOf(apply)).toEqual([]);
      });

      it("gives the cell back as it was on Escape, and keeps the text when the field is left", async () => {
        await openEdits();
        await startEdit(1, 2);
        await field().setValue("Alicia");
        await browser.keys("Escape");
        await expect(cell(1, 2)).toHaveText("Alice");
        expect(await count("#database-work .database-cell input")).toBe(0);
        await expect(changes()).not.toExist();
        await startEdit(1, 2);
        await field().setValue("Alicia");
        // The driver's press on text that takes no focus leaves the focus in the field in WKWebView, so the field is left by taking its focus away.
        await browser.execute(() => (document.activeElement as HTMLElement).blur());
        await expect(cell(1, 2)).toHaveText("Alicia");
        await expect(changes()).toHaveText("変更 1 件");
      });

      it("takes a rewrite back when the text is typed back, and starts a NULL as the empty text that stays NULL", async () => {
        await openEdits();
        await rewrite(1, 2, "Alicia");
        await expect(changes()).toHaveText("変更 1 件");
        await rewrite(1, 2, "Alice");
        await expect(changes()).not.toExist();
        await expect(cell(1, 2)).not.toHaveElementClass("changed");
        await startEdit(2, 3);
        expect(await field().getValue()).toBe("");
        await browser.keys("Enter");
        await expect(cell(2, 3)).toHaveText("NULL");
        await expect(changes()).not.toExist();
        await rewrite(2, 3, "memo");
        await expect(cell(2, 3)).toHaveText("memo");
        expect(await cell(2, 3).getAttribute("data-kind")).toBe("text");
      });

      it("opens no field on a cell that cannot be written: a cut text, binary, a row that cannot be changed, and any cell of a table with no key", async () => {
        await openEdits();
        for (const [r, c] of [[1, 3], [1, 4], [3, 1], [3, 2], [3, 3]]) {
          await doublePress(r, c);
          expect(await count("#database-work .database-cell input")).toBe(0);
        }
        await expect(changes()).not.toExist();
        await openTable();
        for (const c of [1, 2, 3]) {
          await doublePress(1, c);
          expect(await count("#database-work .database-cell input")).toBe(0);
        }
      });

      it("marks the pressed rows that can be deleted with −, struck through in another color, and takes the press off", async () => {
        const { apply } = await openEdits();
        await cell(2, 1).click();
        await expect($("#database-work tbody tr:nth-child(2)")).toHaveElementClass("selected");
        await browser.execute(() => document.querySelector("#database-work tbody tr:nth-child(1) td")!.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })));
        await expect($("#database-work tbody tr:nth-child(1)")).toHaveElementClass("selected");
        await button("remove").click();
        for (const r of [1, 2]) await expect($(`#database-work tbody tr:nth-child(${r})`)).toHaveElementClass("deleted");
        await expect($("#database-work tbody tr:nth-child(3)")).not.toHaveElementClass("deleted");
        expect(await browser.execute(() => getComputedStyle(document.querySelector("#database-work tbody tr:nth-child(2) td")!).textDecorationLine)).toBe("line-through");
        expect(await colorOf(2, 2)).not.toBe(await colorOf(3, 2));
        await expect(changes()).toHaveText("変更 2 件");
        await expect(button("remove")).toBeDisabled();
        expect(await callsOf(apply)).toEqual([]);
        await doublePress(2, 2);
        expect(await count("#database-work .database-cell input")).toBe(0);
      });

      it("keeps − off for a row that cannot be changed and for a table with no key", async () => {
        await openEdits();
        await cell(3, 1).click();
        await expect($("#database-work tbody tr:nth-child(3)")).toHaveElementClass("selected");
        await expect(button("remove")).toBeDisabled();
        await openTable();
        await cell(1, 1).click();
        await expect(button("remove")).toBeDisabled();
      });

      it("calls database_apply on ✓ with the changes in order, a marked row only deleted, and the key as the row was, then reads the page again", async () => {
        const { apply } = await openEdits();
        await rewrite(1, 1, "10");
        await rewrite(1, 2, "Alicia");
        await rewrite(2, 2, "Robert");
        await cell(2, 1).click();
        await button("remove").click();
        await expect(changes()).toHaveText("変更 2 件");
        const records = await mock("database_records", fresh);
        await button("apply").click();
        expect(await waitForCalls(apply)).toEqual([
          {
            id: "p1",
            database: "shop",
            table: "users",
            changes: [
              {
                kind: "update",
                key: [{ column: "id", value: "1" }],
                values: [
                  { column: "id", value: "10" },
                  { column: "name", value: "Alicia" },
                ],
              },
              { kind: "delete", key: [{ column: "id", value: "2" }] },
            ],
          },
        ]);
        expect(await waitForCalls(records)).toEqual([read(0, 1200)]);
        await expect(cell(1, 2)).toHaveText("Alicia");
        await expect(changes()).not.toExist();
        await expect(button("apply")).toBeDisabled();
      });

      it("keeps everything off while ✓ is on its way, and keeps the page where it is", async () => {
        const { apply } = await openEdits();
        await rewrite(1, 2, "Alicia");
        await mock("database_apply", holds);
        await button("apply").click();
        await waitForCalls(apply);
        for (const key of ["add", "remove", "apply", "revert"]) await expect(button(key)).toBeDisabled();
        await doublePress(2, 2);
        expect(await count("#database-work .database-cell input")).toBe(0);
        await mock("database_records", fresh);
        await release("database_apply", { inserted: 0, updated: 1, deleted: 0 });
        await expect(cell(1, 2)).toHaveText("Alicia");
        await waitForCalls("database_records");
      });

      it("shows the refusal of ✓ on a card and keeps every change, so that ✓ can be pressed again", async () => {
        const { calls } = await openEdits();
        await mock("database_connections", ["p1"]);
        const failing = await mock("database_apply", rejects("1 件目の更新で、対象の行が 0 行ありました。変更はすべて取り消しました"));
        await rewrite(1, 2, "Alicia");
        await button("apply").click();
        await waitForCalls(failing);
        await expect($(CARD)).toHaveText("1 件目の更新で、対象の行が 0 行ありました。変更はすべて取り消しました");
        await expect(cell(1, 2)).toHaveText("Alicia");
        await expect(changes()).toHaveText("変更 1 件");
        await expect(button("apply")).toBeEnabled();
        expect(await callsOf(calls)).toEqual([read(0)]);
        const again = await mock("database_apply", { inserted: 0, updated: 1, deleted: 0 });
        await mock("database_records", fresh);
        await button("apply").click();
        expect(await waitForCalls(again)).toHaveLength(1);
      });

      const rowsOf = () => count("#database-work .database-grid tbody tr");
      const addedOf = () => count("#database-work .database-grid tbody tr.added");
      const backgroundOf = (r: number, c: number) => browser.execute((rr, cc) => getComputedStyle(document.querySelector(`#database-work .database-grid tbody tr:nth-child(${rr}) td:nth-child(${cc + 1})`)!).backgroundColor, r, c);
      const kindOf = (r: number, c: number) => cell(r, c).getAttribute("data-kind");

      it("adds an empty row at the end with ＋, every cell 自動 in the insert color, counted as a change, and sends nothing", async () => {
        const { apply } = await openEdits();
        await expect(button("add")).toBeEnabled();
        expect(await rowsOf()).toBe(3);
        await button("add").click();
        expect(await rowsOf()).toBe(4);
        expect(await addedOf()).toBe(1);
        await expect($("#database-work tbody tr:nth-child(4)")).toHaveElementClass("added");
        expect(await textsOf("#database-work .database-grid tbody tr:nth-child(4) td.rn")).toEqual(["4"]);
        expect(await textsOf("#database-work .database-grid tbody tr:nth-child(4) td.database-cell")).toEqual(["自動", "自動", "自動", "自動"]);
        expect(await kindOf(4, 1)).toBe("null");
        expect(await backgroundOf(4, 2)).not.toBe(await backgroundOf(3, 2));
        await expect(changes()).toHaveText("変更 1 件");
        await expect(button("apply")).toBeEnabled();
        await expect(button("revert")).toBeEnabled();
        await button("add").click();
        expect(await addedOf()).toBe(2);
        await expect(changes()).toHaveText("変更 2 件");
        expect(await callsOf(apply)).toEqual([]);
      });

      it("adds a row to a table with no key too, and takes it back with − though no row of that table can be marked", async () => {
        await openTable();
        await button("add").click();
        expect(await addedOf()).toBe(1);
        await expect(changes()).toHaveText("変更 1 件");
        await expect(button("remove")).toBeDisabled();
        await $("#database-work .database-grid tbody tr.added td:nth-child(2)").click();
        await expect($("#database-work tbody tr.added")).toHaveElementClass("selected");
        await expect(button("remove")).toBeEnabled();
        await button("remove").click();
        expect(await addedOf()).toBe(0);
        await expect(changes()).not.toExist();
      });

      it("fills a cell of an added row, makes it NULL with Delete in the empty field and gives 自動 back with Backspace, and keeps it as it was on Escape and on an empty Enter", async () => {
        const { apply } = await openEdits();
        await button("add").click();
        await startEdit(4, 2);
        expect(await field().getValue()).toBe("");
        await field().setValue("Dave");
        await browser.keys("Enter");
        await expect(cell(4, 2)).toHaveText("Dave");
        expect(await kindOf(4, 2)).toBe("text");
        await expect(cell(4, 2)).toHaveAttribute("title", "Dave");
        await expect(cell(4, 1)).toHaveText("自動");
        await startEdit(4, 2);
        expect(await field().getValue()).toBe("Dave");
        await field().setValue("Zed");
        await browser.keys("Escape");
        await expect(cell(4, 2)).toHaveText("Dave");
        await startEdit(4, 2);
        await browser.keys("Backspace");
        expect(await field().getValue()).toBe("");
        await browser.keys("Enter");
        await expect(cell(4, 2)).toHaveText("Dave");
        await startEdit(4, 2);
        await browser.keys("Backspace");
        await browser.keys("Delete");
        expect(await count("#database-work .database-cell input")).toBe(0);
        await expect(cell(4, 2)).toHaveText("NULL");
        expect(await kindOf(4, 2)).toBe("null");
        await startEdit(4, 2);
        expect(await field().getValue()).toBe("");
        await browser.keys("Backspace");
        await expect(cell(4, 2)).toHaveText("自動");
        await rewrite(4, 1, "99");
        await expect(cell(4, 1)).toHaveText("99");
        await expect(changes()).toHaveText("変更 1 件");
        expect(await callsOf(apply)).toEqual([]);
      });

      it("keeps an added row as the same element and a field of it open, with the focus, when something else draws the pane", async () => {
        await openEdits();
        await button("add").click();
        await browser.execute(() => {
          for (const td of document.querySelectorAll("#database-work .database-grid tr.added td")) (td as HTMLElement & { kept?: boolean }).kept = true;
        });
        await startEdit(4, 2);
        await field().setValue("Dave");
        await browser.execute(() => document.querySelector<HTMLElement>("#database-work tbody tr:nth-child(2) td:first-child")!.click());
        await expect($("#database-work tbody tr:nth-child(2)")).toHaveElementClass("selected");
        expect(await count("#database-work .database-cell input")).toBe(1);
        expect(await browser.execute(() => document.activeElement === document.querySelector("#database-work .database-cell input"))).toBe(true);
        await browser.keys("Enter");
        await expect(cell(4, 2)).toHaveText("Dave");
        expect(await browser.execute(() => [...document.querySelectorAll("#database-work .database-grid tr.added td")].every((td) => (td as HTMLElement & { kept?: boolean }).kept === true))).toBe(true);
      });

      it("takes an added row back with −, with what was typed in it, so that the rows after it move up, and ✗ takes all of them back", async () => {
        const { apply } = await openEdits();
        await button("add").click();
        await button("add").click();
        await rewrite(5, 2, "Zed");
        await cell(4, 1).click();
        await expect($("#database-work tbody tr:nth-child(4)")).toHaveElementClass("selected");
        await expect(button("remove")).toBeEnabled();
        await button("remove").click();
        expect(await rowsOf()).toBe(4);
        expect(await addedOf()).toBe(1);
        await expect(cell(4, 2)).toHaveText("Zed");
        await expect($("#database-work tbody tr:nth-child(4)")).not.toHaveElementClass("selected");
        await expect(changes()).toHaveText("変更 1 件");
        await expect(button("remove")).toBeDisabled();
        await button("add").click();
        await button("revert").click();
        expect(await rowsOf()).toBe(3);
        await expect(changes()).not.toExist();
        await expect(button("apply")).toBeDisabled();
        await expect(button("add")).toBeEnabled();
        expect(await callsOf(apply)).toEqual([]);
      });

      it("takes back the pressed rows that were added and marks the pressed rows of the page with one press of −", async () => {
        await openEdits();
        await button("add").click();
        await cell(2, 1).click();
        await browser.execute(() => document.querySelector("#database-work tbody tr:nth-child(4) td")!.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })));
        await button("remove").click();
        expect(await addedOf()).toBe(0);
        await expect($("#database-work tbody tr:nth-child(2)")).toHaveElementClass("deleted");
        await expect(changes()).toHaveText("変更 1 件");
      });

      it("keeps the width of a column in the cells of an added row", async () => {
        await openEdits();
        await browser.execute(() => {
          for (const cellNode of document.querySelectorAll<HTMLElement>("#database-work .database-grid tr > :nth-child(3)")) cellNode.style.width = cellNode.style.minWidth = cellNode.style.maxWidth = "200px";
        });
        await button("add").click();
        const widths = await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#database-work .database-grid tbody tr > :nth-child(3)")].map((td) => td.style.width));
        expect(widths).toEqual(["200px", "200px", "200px", "200px"]);
      });

      it("calls database_apply on ✓ with the inserts after the updates and the deletes, only the columns that were filled, NULL as null, and a row with nothing filled as an empty insert", async () => {
        const { apply } = await openEdits();
        await rewrite(1, 2, "Alicia");
        await cell(2, 1).click();
        await button("remove").click();
        await button("add").click();
        await button("add").click();
        await rewrite(4, 2, "Dave");
        await startEdit(4, 3);
        await browser.keys("Delete");
        await expect(changes()).toHaveText("変更 4 件");
        const records = await mock("database_records", fresh);
        await button("apply").click();
        expect(await waitForCalls(apply)).toEqual([
          {
            id: "p1",
            database: "shop",
            table: "users",
            changes: [
              { kind: "update", key: [{ column: "id", value: "1" }], values: [{ column: "name", value: "Alicia" }] },
              { kind: "delete", key: [{ column: "id", value: "2" }] },
              {
                kind: "insert",
                values: [
                  { column: "name", value: "Dave" },
                  { column: "note", value: null },
                ],
              },
              { kind: "insert", values: [] },
            ],
          },
        ]);
        expect(await waitForCalls(records)).toEqual([read(0, 1200)]);
        expect(await rowsOf()).toBe(1);
        await expect(changes()).not.toExist();
      });

      it("sends an insert for a table with no key, and keeps the added rows when ✓ is refused", async () => {
        await openTable();
        await mock("database_connections", ["p1"]);
        const failing = await mock("database_apply", rejects("1 件目の追加に失敗しました。変更はすべて取り消しました"));
        await button("add").click();
        await rewrite(3, 2, "Dave");
        await button("apply").click();
        expect(await waitForCalls(failing)).toEqual([{ id: "p1", database: "shop", table: "users", changes: [{ kind: "insert", values: [{ column: "name", value: "Dave" }] }] }]);
        await expect($(CARD)).toHaveText("1 件目の追加に失敗しました。変更はすべて取り消しました");
        expect(await addedOf()).toBe(1);
        await expect(cell(3, 2)).toHaveText("Dave");
        await expect(changes()).toHaveText("変更 1 件");
        await expect(button("apply")).toBeEnabled();
      });

      it("stops the page buttons while a row is added, and asks before another table is opened", async () => {
        await openEdits();
        await button("add").click();
        for (const key of ["reload", "first", "prev", "next", "last"]) await expect(button(key)).toBeDisabled();
        await expect(pageInput()).toHaveElementProperty("readOnly", true);
        const other = await mock("database_records", page0);
        await row("p1/d/shop/t/orders").click();
        await expect(popup()).toBeDisplayed();
        await expect($('.pop[role="alertdialog"] p')).toHaveText("確定していない 1 件の変更は、データベースに送られていません。移ると、すべて消えます。");
        await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
        expect(await callsOf(other)).toEqual([]);
        await row("p1/d/shop/t/orders").click();
        await $('.pop[role="alertdialog"] .text-btn.danger').click();
        await waitForCalls(other);
        await $('#database-work-tabs [data-key="open-p1/d/shop/t/users"]').click();
        expect(await addedOf()).toBe(0);
        await expect(changes()).not.toExist();
      });

      it("takes everything gathered back on ✗, and calls nothing", async () => {
        const { apply } = await openEdits();
        await rewrite(1, 2, "Alicia");
        await cell(2, 1).click();
        await button("remove").click();
        await expect(changes()).toHaveText("変更 2 件");
        await button("revert").click();
        await expect(cell(1, 2)).toHaveText("Alice");
        await expect(cell(1, 2)).not.toHaveElementClass("changed");
        await expect($("#database-work tbody tr:nth-child(2)")).not.toHaveElementClass("deleted");
        await expect(changes()).not.toExist();
        for (const key of ["remove", "apply", "revert"]) await expect(button(key)).toBeDisabled();
        expect(await callsOf(apply)).toEqual([]);
      });

      it("stops the page buttons, the reload and the page field while something is gathered, and starts them again when it is not", async () => {
        const { calls } = await openEdits();
        for (const key of ["reload", "next", "last"]) await expect(button(key)).toBeEnabled();
        await rewrite(1, 2, "Alicia");
        for (const key of ["reload", "first", "prev", "next", "last"]) await expect(button(key)).toBeDisabled();
        await expect(pageInput()).toHaveElementProperty("readOnly", true);
        await pageInput().click();
        await browser.keys("Enter");
        expect(await callsOf(calls)).toEqual([read(0)]);
        await button("revert").click();
        for (const key of ["reload", "next", "last"]) await expect(button(key)).toBeEnabled();
        await expect(pageInput()).toHaveElementProperty("readOnly", false);
      });

      it("asks before another table is opened, drops the changes on 捨てる and keeps them on キャンセル", async () => {
        await openEdits();
        await rewrite(1, 2, "Alicia");
        const other = await mock("database_records", page0);
        await row("p1/d/shop/t/orders").click();
        await expect(popup()).toBeDisplayed();
        await expect($('.pop[role="alertdialog"] p')).toHaveText("確定していない 1 件の変更は、データベースに送られていません。移ると、すべて消えます。");
        await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
        await expect(popup()).not.toExist();
        expect(await callsOf(other)).toEqual([]);
        await expect($("#database-work h3")).toHaveText("shop.users");
        await expect(changes()).toHaveText("変更 1 件");
        await row("p1/d/shop/t/orders").click();
        await $('.pop[role="alertdialog"] .text-btn.danger').click();
        expect(await waitForCalls(other)).toEqual([{ ...read(0), table: "orders" }]);
        await expect($("#database-work h3")).toHaveText("shop.orders");
        await $('#database-work-tabs [data-key="open-p1/d/shop/t/users"]').click();
        await expect(cell(1, 2)).toHaveText("Alice");
        await expect(changes()).not.toExist();
      });

      it("keeps the text of a field that is open when ✓ is pressed, and sends it with the other changes", async () => {
        const { apply } = await openEdits();
        await rewrite(1, 2, "Alicia");
        await startEdit(2, 2);
        await field().setValue("Robert");
        const prevented = await browser.execute(() => {
          const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
          document.querySelector('#database-work [data-key="apply"]')!.dispatchEvent(e);
          return e.defaultPrevented;
        });
        expect(prevented).toBe(true);
        expect(await count("#database-work .database-cell input")).toBe(1);
        await button("apply").click();
        expect(await waitForCalls(apply)).toEqual([
          {
            id: "p1",
            database: "shop",
            table: "users",
            changes: [
              { kind: "update", key: [{ column: "id", value: "1" }], values: [{ column: "name", value: "Alicia" }] },
              { kind: "update", key: [{ column: "id", value: "2" }], values: [{ column: "name", value: "Robert" }] },
            ],
          },
        ]);
      });

      it("asks before the edit pane of the connection saves, under 保存, saves nothing and keeps the edit pane on キャンセル, and saves on 捨てる", async () => {
        await openEdits();
        await rewrite(1, 2, "Alicia");
        const save = await mock("database_profile_save", databaseProfile("p1", "Example direct"));
        await mock("database_connections", []);
        await pickFromMenu("p1", "編集");
        await $("#database-form button[type=submit]").click();
        await expect(popup()).toBeDisplayed();
        await expect($('.pop[role="alertdialog"] p')).toHaveText("確定していない 1 件の変更は、データベースに送られていません。移ると、すべて消えます。");
        expect(await callsOf(save)).toEqual([]);
        await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
        await expect(popup()).not.toExist();
        await expect($("#database-form")).toExist();
        await expect($("#database-form button[type=submit]")).toBeEnabled();
        expect(await callsOf(save)).toEqual([]);
        await $("#database-form button[type=submit]").click();
        await $('.pop[role="alertdialog"] .text-btn.danger').click();
        expect(await waitForCalls(save)).toHaveLength(1);
        await expect($("#database-form")).not.toExist();
        await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
      });

      it("asks before a query is opened with the plus, keeps the table and the changes on キャンセル, and opens the query on 捨てる", async () => {
        await openEdits();
        await rewrite(1, 2, "Alicia");
        await $('#database-work-tabs [data-key="new-query"]').click();
        await expect(popup()).toBeDisplayed();
        await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
        await expect(popup()).not.toExist();
        await expect($("#database-work h3")).toHaveText("shop.users");
        await expect(changes()).toHaveText("変更 1 件");
        expect(await count("#database-work-tabs [data-key^='open-query-']")).toBe(0);
        await $('#database-work-tabs [data-key="new-query"]').click();
        await $('.pop[role="alertdialog"] .text-btn.danger').click();
        await expect($('#database-work-tabs [data-key="open-query-1"]')).toHaveAttribute("aria-selected", "true");
        await expect($("#database-work .database-sql-text")).toBeDisplayed();
        await $('#database-work-tabs [data-key="open-p1/d/shop/t/users"]').click();
        await expect(cell(1, 2)).toHaveText("Alice");
        await expect(changes()).not.toExist();
      });

      it("asks before the same table is read again by a press on its row, the tab オブジェクト, the database row, a close of its tab, and asks nothing with nothing gathered", async () => {
        await openEdits();
        await rewrite(1, 2, "Alicia");
        const again = await mock("database_records", edits);
        await row("p1/d/shop/t/users").click();
        await expect(popup()).toBeDisplayed();
        await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
        expect(await callsOf(again)).toEqual([]);
        await $('#database-work-tabs [data-key="open-objects"]').click();
        await expect(popup()).toBeDisplayed();
        await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
        await row("p1/d/shop").click();
        await expect(popup()).toBeDisplayed();
        await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
        await $('#database-work-tabs [data-key="close-p1/d/shop/t/users"]').click();
        await expect(popup()).toBeDisplayed();
        await expect($("#database-work h3")).toHaveText("shop.users");
        await $('.pop[role="alertdialog"] .text-btn.danger').click();
        await expect($("#database-work h3")).toHaveText("shop");
        expect(await count("#database-work-tabs .database-open-item")).toBe(1);
        await row("p1/d/shop/t/users").click();
        await waitForCalls(again);
        await expect(popup()).not.toExist();
      });

      it("asks before another screen is shown, stays on the database screen on キャンセル and leaves on 捨てる", async () => {
        await openEdits();
        await rewrite(1, 2, "Alicia");
        await $("#nav-mail").click();
        await expect(popup()).toBeDisplayed();
        await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
        await expect($("#database")).toBeDisplayed();
        await expect(changes()).toHaveText("変更 1 件");
        await $("#nav-mail").click();
        await $('.pop[role="alertdialog"] .text-btn.danger').click();
        await expect($("#database")).not.toBeDisplayed();
        await $("#nav-database").click();
        await expect($("#database")).toBeDisplayed();
        await expect(cell(1, 2)).toHaveText("Alice");
        await expect(changes()).not.toExist();
      });
    });

    it("goes back to the table list on a press on the database, and the next press on a table opens the records again", async () => {
      await openTable();
      await row("p1/d/shop").click();
      await expect($("#database-work h3")).toHaveText("shop");
      expect(await count("#database-work .database-grid")).toBe(0);
      expect(await count("#database-work tbody tr")).toBe(3);
      await row("p1/d/shop").click();
      await waitForCalls("database_tables", 2);
      await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 3);
      const again = await mock("database_records", page0);
      await row("p1/d/shop/t/users").click();
      await waitForCalls(again);
      await expect($("#database-work h3")).toHaveText("shop.users");
    });
  });

  describe("tabs of the tables", () => {
    const users = databaseRecords(["id", "name"], [[databaseCell("1", "number"), databaseCell("Alice")]], { summary: "1–1 行目", tsv: "id\tname\n1\tAlice" });
    const orders = databaseRecords(["id", "total"], [[databaseCell("7", "number"), databaseCell("980", "number")]], { summary: "7–7 行目", tsv: "id\ttotal\n7\t980" });
    const strip = "#database-work-tabs";
    const openTab = (name: string) => $(`${strip} [data-key="open-p1/d/shop/t/${name}"]`);
    const objectsTab = () => $(`${strip} [data-key="open-objects"]`);
    const closeOf = (name: string) => $(`${strip} [data-key="close-p1/d/shop/t/${name}"]`);
    const stripTabs = () => textsOf(`${strip} [role="tab"]`);
    const selectedTabs = () => browser.execute((s) => [...document.querySelectorAll(`${s} [role="tab"][aria-selected="true"]`)].map((e) => e.textContent), strip);
    const cells = () => browser.execute(() => [...document.querySelectorAll("#database-work .database-grid tbody tr")].map((tr) => [...tr.querySelectorAll("td.database-cell")].map((td) => td.textContent)));

    async function openShop() {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount("#database-work tbody tr", 3);
    }
    async function pressTable(name: string, records: typeof users, summary: string) {
      const command = await mock("database_records", records);
      await row(`p1/d/shop/t/${name}`).click();
      await waitForCalls(command);
      await expect($("#database-work .database-range")).toHaveText(summary);
      return command;
    }

    it("has the strip with オブジェクト only, selected and with no close button, over the table list of the database", async () => {
      await openShop();
      await expect($(strip)).toBeDisplayed();
      expect(await stripTabs()).toEqual(["オブジェクト"]);
      expect(await selectedTabs()).toEqual(["オブジェクト"]);
      expect(await count(`${strip} .database-open-close`)).toBe(0);
      expect(await count("#database-work table.database-tables")).toBe(1);
    });

    it("draws no strip while no database is pressed", async () => {
      await openTree();
      await expect($(strip)).not.toBeDisplayed();
      await row("p1/d/shop").click();
      await expect($(strip)).toBeDisplayed();
      await row("p1").click();
      await expect($(strip)).not.toBeDisplayed();
    });

    it("opens a tab for a table on a press in the tree, selected, with the tabs of the table and a close button", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      expect(await stripTabs()).toEqual(["オブジェクト", "users"]);
      expect(await selectedTabs()).toEqual(["users"]);
      await expect(openTab("users")).toHaveAttribute("title", "shop.users");
      await expect(closeOf("users")).toHaveAttribute("aria-label", "usersを閉じる");
      expect(await textsOf("#database-work [role='tab']")).toEqual(["レコード", "構造"]);
      await expect($("#database-work h3")).toHaveText("shop.users");
      expect(await count("#database-work table.database-tables")).toBe(0);
    });

    it("opens a tab for a table on a press on a row of the table list", async () => {
      await openShop();
      const command = await mock("database_records", users);
      await $('#database-work [data-key="table-users"]').click();
      await waitForCalls(command);
      expect(await stripTabs()).toEqual(["オブジェクト", "users"]);
      expect(await selectedTabs()).toEqual(["users"]);
    });

    it("moves to the tab of a table that is open on a second press, with no second tab, and reads the first page again", async () => {
      await openShop();
      const command = await pressTable("users", users, "1–1 行目");
      await pressTable("orders", orders, "7–7 行目");
      expect(await stripTabs()).toEqual(["オブジェクト", "users", "orders"]);
      await row("p1/d/shop/t/users").click();
      await waitForCalls(command, 2);
      expect(await stripTabs()).toEqual(["オブジェクト", "users", "orders"]);
      expect(await selectedTabs()).toEqual(["users"]);
      await expect($("#database-work h3")).toHaveText("shop.users");
      await expect(row("p1/d/shop/t/users")).toHaveAttribute("aria-pressed", "true");
    });

    it("moves to a tab with its records kept, calling nothing and selecting its row in the tree", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      await pressTable("orders", orders, "7–7 行目");
      expect(await cells()).toEqual([["7", "980"]]);
      await openTab("users").click();
      await expect($("#database-work .database-range")).toHaveText("1–1 行目");
      expect(await cells()).toEqual([["1", "Alice"]]);
      await expect(row("p1/d/shop/t/users")).toHaveAttribute("aria-pressed", "true");
      await expect(row("p1/d/shop/t/orders")).toHaveAttribute("aria-pressed", "false");
      await openTab("orders").click();
      await expect($("#database-work .database-range")).toHaveText("7–7 行目");
      expect(await cells()).toEqual([["7", "980"]]);
      expect(await callsOf("database_records")).toHaveLength(1);
    });

    it("keeps the selected tab of a table (the structure) in its tab while another tab is selected", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      await mock("database_structure", databaseStructure([databaseColumn("id", "bigint")], "1 列 / InnoDB / utf8mb4"));
      await $('#database-work [data-tab="structure"]').click();
      await expect($("#database-work .database-range")).toHaveText("1 列 / InnoDB / utf8mb4");
      await pressTable("orders", orders, "7–7 行目");
      await expect($('#database-work [data-tab="records"]')).toHaveAttribute("aria-selected", "true");
      await openTab("users").click();
      await expect($('#database-work [data-tab="structure"]')).toHaveAttribute("aria-selected", "true");
      await expect($("#database-work .database-range")).toHaveText("1 列 / InnoDB / utf8mb4");
      expect(await callsOf("database_structure")).toHaveLength(1);
    });

    it("selects オブジェクト on a press on its tab: the table list of the database, nothing called, the row of the database pressed", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      const tables = await callsOf("database_tables");
      await objectsTab().click();
      expect(await selectedTabs()).toEqual(["オブジェクト"]);
      await expect($("#database-work h3")).toHaveText("shop");
      expect(await count("#database-work table.database-tables")).toBe(1);
      expect(await stripTabs()).toEqual(["オブジェクト", "users"]);
      await expect(row("p1/d/shop")).toHaveAttribute("aria-pressed", "true");
      await expect(row("p1/d/shop/t/users")).toHaveAttribute("aria-pressed", "false");
      expect(await callsOf("database_tables")).toEqual(tables);
    });

    it("selects オブジェクト on a press on the database in the tree, and keeps the tabs", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      await row("p1/d/shop").click();
      expect(await selectedTabs()).toEqual(["オブジェクト"]);
      expect(await stripTabs()).toEqual(["オブジェクト", "users"]);
      await openTab("users").click();
      expect(await cells()).toEqual([["1", "Alice"]]);
    });

    it("closes a tab with its button, calling nothing, and selects オブジェクト when it was the selected one", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      await pressTable("orders", orders, "7–7 行目");
      await closeOf("orders").click();
      expect(await stripTabs()).toEqual(["オブジェクト", "users"]);
      expect(await selectedTabs()).toEqual(["オブジェクト"]);
      await expect($("#database-work h3")).toHaveText("shop");
      expect(await count("#database-work table.database-tables")).toBe(1);
      await expect(row("p1/d/shop")).toHaveAttribute("aria-pressed", "true");
      expect(await callsOf("database_records")).toHaveLength(1);
      await closeOf("users").click();
      expect(await stripTabs()).toEqual(["オブジェクト"]);
    });

    it("keeps the selected tab when another tab is closed, and opens a closed table again with a read", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      await pressTable("orders", orders, "7–7 行目");
      await closeOf("users").click();
      expect(await stripTabs()).toEqual(["オブジェクト", "orders"]);
      expect(await selectedTabs()).toEqual(["orders"]);
      expect(await cells()).toEqual([["7", "980"]]);
      const again = await pressTable("users", users, "1–1 行目");
      expect(await callsOf(again)).toHaveLength(1);
      expect(await stripTabs()).toEqual(["オブジェクト", "orders", "users"]);
    });

    it("closes the tabs of a connection that is disconnected, and draws no strip", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      await mock("database_disconnect", null);
      await pickFromMenu("p1", "切断");
      await expect($(strip)).not.toBeDisplayed();
      expect(await count(`${strip} > *`)).toBe(0);
      await mock("database_connect", ["information_schema", "shop"]);
      await row("p1").click();
      await waitForCount('#database-side-feed [data-key^="p1/d/"]', 2);
      await row("p1/d/shop").click();
      await waitForCount("#database-work tbody tr", 3);
      expect(await stripTabs()).toEqual(["オブジェクト"]);
    });

    it("closes the tabs of a database whose tree is closed from its menu, and draws no strip", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      await rightPress("p1/d/shop");
      await $('.menu button[role="menuitem"]:nth-child(2)').click();
      await expect($(strip)).not.toBeDisplayed();
      await row("p1/d/shop").click();
      await waitForCount("#database-work tbody tr", 3);
      expect(await stripTabs()).toEqual(["オブジェクト"]);
    });

    it("has no control on the strip but the tabs, the close buttons and the plus", async () => {
      await openShop();
      await pressTable("users", users, "1–1 行目");
      expect(await count(`${strip} button`)).toBe(4);
      expect(await count(`${strip} input, ${strip} textarea, ${strip} [placeholder]`)).toBe(0);
    });
  });

  describe("structure of a table", () => {
    const page0 = databaseRecords(["id", "name"], [[databaseCell("1", "number"), databaseCell("Alice")]], { summary: "1–1 行目 / 約 1,200 行" });
    const comment = "注文を作ったユーザー".repeat(40);
    const structure = databaseStructure([
      databaseColumn("id", "bigint unsigned", { key: "PRI", comment: "注文の ID" }),
      databaseColumn("user_id", "int", { key: "MUL", comment }),
      databaseColumn("note", "varchar(255)", { nullable: true, default: "NULL" }),
      databaseColumn("status", "tinyint(1)", { default: "0" }),
    ]);
    const asked = { id: "p1", database: "shop", table: "users" };
    const tab = (id: string) => $(`#database-work [data-tab="${id}"]`);
    const grid = () =>
      browser.execute(() => [...document.querySelectorAll("#database-work .database-grid:not(.database-structure) tbody tr")].map((tr) => [...tr.querySelectorAll("td.database-cell")].map((td) => td.textContent)));
    const cells = () =>
      browser.execute(() => [...document.querySelectorAll("#database-work .database-structure tbody tr")].map((tr) => [...tr.querySelectorAll("td.database-cell")].map((td) => td.textContent)));

    async function openTable() {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 3);
      const records = await mock("database_records", page0);
      await row("p1/d/shop/t/users").click();
      await waitForCalls(records);
      await expect($("#database-work .database-range")).toHaveText(page0.summary);
      return records;
    }

    it("draws the border and the ruled lines and changes the width of a column by its grip, kept when the structure is read again", async () => {
      await openTable();
      await mock("database_structure", structure);
      await tab("structure").click();
      await expect($("#database-work .database-structure")).toExist();
      hasBorderAndRuledLines(await lines());
      expect(await count("#database-work .database-structure thead .database-grip")).toBe(6);
      const before = await columnWidths(6);
      await dragGrip(6, 150);
      const sized = await columnWidths(6);
      for (const w of sized) near(w, before[0] + 150);
      await tab("records").click();
      await tab("structure").click();
      await expect($("#database-work .database-structure")).toExist();
      expect(await columnWidths(6)).toEqual(sized);
    });

    it("has the tabs レコード and 構造 with レコード selected, and calls database_structure on a press of 構造 only", async () => {
      await openTable();
      expect(await textsOf("#database-work [role='tab']")).toEqual(["レコード", "構造"]);
      await expect(tab("records")).toHaveAttribute("aria-selected", "true");
      await expect(tab("structure")).toHaveAttribute("aria-selected", "false");
      expect(await callsOf("database_structure")).toEqual([]);
      const command = await mock("database_structure", structure);
      await tab("structure").click();
      expect(await waitForCalls(command)).toEqual([asked]);
      await expect(tab("structure")).toHaveAttribute("aria-selected", "true");
      await expect(tab("records")).toHaveAttribute("aria-selected", "false");
    });

    it("draws the columns with the name, type, NULL, key, default and comment, and the summary under them", async () => {
      await openTable();
      await mock("database_structure", structure);
      await tab("structure").click();
      await expect($("#database-work .database-range")).toHaveText("4 列 / InnoDB / utf8mb4");
      expect(await textsOf("#database-work .database-structure thead th:not(.rn)")).toEqual(["名前", "型", "NULL", "キー", "既定値", "注釈"]);
      expect(await textsOf("#database-work .database-structure tbody td.rn")).toEqual(["1", "2", "3", "4"]);
      expect(await cells()).toEqual([
        ["id", "bigint unsigned", "NO", "PRI", "", "注文の ID"],
        ["user_id", "int", "NO", "MUL", "", comment],
        ["note", "varchar(255)", "YES", "", "NULL", ""],
        ["status", "tinyint(1)", "NO", "", "0", ""],
      ]);
      expect(await count("#database-work .database-grid")).toBe(1);
      expect(await count('#database-work .database-pager button:not([data-key="copy"])')).toBe(0);
    });

    it("cuts a long comment in its cell with the text as its title", async () => {
      await openTable();
      await mock("database_structure", structure);
      await tab("structure").click();
      const cell = $("#database-work .database-structure tbody tr:nth-child(2) td:nth-child(7)");
      await expect(cell).toHaveAttribute("title", comment);
      expect((await cell.getSize("width")) as number).toBeLessThan(400);
    });

    it("keeps the table when the tab changes: the title, the selected row, and the records are not read again", async () => {
      const records = await openTable();
      await mock("database_structure", structure);
      await tab("structure").click();
      await expect($("#database-work .database-range")).toHaveText("4 列 / InnoDB / utf8mb4");
      await expect($("#database-work h3")).toHaveText("shop.users");
      await expect(row("p1/d/shop/t/users")).toHaveAttribute("aria-pressed", "true");
      await tab("records").click();
      await expect($("#database-work .database-range")).toHaveText(page0.summary);
      await expect($("#database-work h3")).toHaveText("shop.users");
      await expect(row("p1/d/shop/t/users")).toHaveAttribute("aria-pressed", "true");
      expect(await grid()).toEqual([["1", "Alice"]]);
      expect(await callsOf(records)).toEqual([{ ...asked, page: 0, estimate: null }]);
      expect(await callsOf("database_tables")).toHaveLength(1);
    });

    it("reads the structure again at every press of its tab, and not on a press of the tab that is selected", async () => {
      await openTable();
      const command = await mock("database_structure", structure);
      await tab("structure").click();
      await waitForCalls(command);
      await tab("structure").click();
      await tab("records").click();
      await tab("structure").click();
      expect(await waitForCalls(command, 2)).toEqual([asked, asked]);
    });

    it("selects the records again when a table is pressed", async () => {
      await openTable();
      await mock("database_structure", structure);
      await tab("structure").click();
      await expect(tab("structure")).toHaveAttribute("aria-selected", "true");
      const records = await mock("database_records", page0);
      await row("p1/d/shop/t/users").click();
      await waitForCalls(records);
      await expect(tab("records")).toHaveAttribute("aria-selected", "true");
      expect(await count("#database-work .database-structure")).toBe(0);
    });

    it("shows 読み込み中… while the structure is read, and draws the columns after", async () => {
      await openTable();
      const command = await mock("database_structure", holds);
      await tab("structure").click();
      await waitForCalls(command);
      await expect($("#database-work .database-range")).toHaveText("読み込み中…");
      expect(await count("#database-work .database-structure")).toBe(0);
      await release("database_structure", structure);
      await expect($("#database-work .database-range")).toHaveText("4 列 / InnoDB / utf8mb4");
      expect(await count("#database-work .database-structure tbody tr")).toBe(4);
    });

    it("draws only the summary for a table with no column", async () => {
      await openTable();
      await mock("database_structure", databaseStructure([], "0 列"));
      await tab("structure").click();
      await expect($("#database-work .database-range")).toHaveText("0 列");
      expect(await count("#database-work .database-structure")).toBe(0);
      await expect($('#database-work [data-key="copy"]')).toBeDisabled();
    });

    it("puts the copy at the left of the footer, off while the structure is read, and copies the text Rust made", async () => {
      await openTable();
      await stubClipboard();
      const text = "名前\t型\nid\tbigint unsigned";
      const command = await mock("database_structure", holds);
      await tab("structure").click();
      await waitForCalls(command);
      await expect($('#database-work [data-key="copy"]')).toBeDisabled();
      await release("database_structure", databaseStructure([databaseColumn("id", "bigint unsigned")], "1 列 / InnoDB / utf8mb4", text));
      await expect($("#database-work .database-range")).toHaveText("1 列 / InnoDB / utf8mb4");
      const order = await browser.execute(() => [...document.querySelectorAll("#database-work .database-pager > *")].map((n) => (n as HTMLElement).dataset.key ?? n.className));
      expect(order).toEqual(["copy", "database-range"]);
      await expect($('#database-work [data-key="copy"]')).toHaveAttribute("aria-label", "一覧をコピー");
      await $('#database-work [data-key="copy"]').click();
      await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the clipboard was never written" });
      expect(await copiedTexts()).toEqual([text]);
    });

    it("shows the error of a read on a card with the connection kept, and a press on the tab again reads it", async () => {
      await openTable();
      const message = "MySQL がエラーを返しました (1142): SELECT command denied";
      await mock("database_structure", rejects(message));
      await mock("database_connections", ["p1"]);
      await tab("structure").click();
      await waitForCalls("database_structure");
      await waitForCard(message);
      expect(await count("#database-work .database-note")).toBe(0);
      expect(await count("#database-work .database-structure")).toBe(0);
      await expect($('#database-work [data-key="copy"]')).toBeDisabled();
      await expect(dot("p1")).toHaveAttribute("data-state", "connected");
      await tab("records").click();
      const again = await mock("database_structure", structure);
      await tab("structure").click();
      await waitForCalls(again);
      await expect($("#database-work .database-range")).toHaveText("4 列 / InnoDB / utf8mb4");
      await waitForCount(CARDS, 0);
    });

    it("closes the tree of a connection that the read shows lost, and says why on a card", async () => {
      await openTable();
      await mock("database_structure", rejects(lost));
      await mock("database_connections", []);
      await tab("structure").click();
      await waitForCalls("database_structure");
      await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
      await waitForCard(lost);
      expect(await notes()).toEqual([]);
      await expect(dot("p1")).toHaveAttribute("data-state", "closed");
      expect(await count("#database-work > *")).toBe(0);
    });

    it("has no control on the structure but the three tabs and the copy, and no input", async () => {
      await openTable();
      await mock("database_structure", structure);
      await tab("structure").click();
      await expect($("#database-work .database-range")).toHaveText("4 列 / InnoDB / utf8mb4");
      expect(await textsOf("#database-work button")).toEqual(["レコード", "構造", ""]);
      expect(await count("#database-work input, #database-work textarea, #database-work [contenteditable]")).toBe(0);
    });
  });

  describe("query tabs", () => {
    const result = databaseSqlResult(
      ["id", "name", "deleted_at"],
      [
        [databaseCell("1", "number"), databaseCell("Alice"), databaseNull],
        [databaseCell("2", "number"), databaseCell("Bob"), databaseCell("2024-01-02 03:04:05")],
      ],
      "2 行 / 12 ms",
    );
    const text = "SELECT id, name, deleted_at FROM users;";
    const ran = (sql = text, database = "shop", id = "p1") => ({ id, database, sql });
    const strip = "#database-work-tabs";
    const add = () => $(`${strip} [data-key="new-query"]`);
    const stripTabs = () => textsOf(`${strip} [role="tab"]`);
    const selectedTabs = () => browser.execute((s) => [...document.querySelectorAll(`${s} [role="tab"][aria-selected="true"]`)].map((e) => e.textContent), strip);
    const openTab = (key: string) => $(`${strip} [data-key="open-${key}"]`);
    const closeOf = (key: string) => $(`${strip} [data-key="close-${key}"]`);
    const input = () => $("#database-work .database-sql-text");
    const waitForSqlEditor = () => waitForCount("#database-work .database-sql-text .cm-content", 1);
    const sqlText = () =>
      browser.execute(() => {
        const dom = document.querySelector("#database-work .database-sql-text .cm-editor");
        return window.__e2e_editors__.find((editor) => editor.dom === dom)?.text() ?? "";
      });
    const setSqlText = async (value: string) => {
      await waitForSqlEditor();
      await browser.execute(
        (v, once) => {
          if (!window.__e2e_once__(once)) return;
          const dom = document.querySelector("#database-work .database-sql-text .cm-editor");
          window.__e2e_editors__.find((editor) => editor.dom === dom)?.edit(v);
        },
        value,
        onceId(),
      );
    };
    const sqlFocused = () => browser.execute(() => document.activeElement === document.querySelector("#database-work .database-sql-text .cm-content"));
    const run = () => $('#database-work [data-key="run"]');
    const format = () => $('#database-work [data-key="format"]');
    const range = () => $("#database-work .database-range");
    const split = () => $('#database-work [data-key="query-split"]');
    const grid = () => browser.execute(() => [...document.querySelectorAll("#database-work .database-grid tbody tr")].map((tr) => [...tr.querySelectorAll("td.database-cell")].map((td) => td.textContent)));
    const options = (key: string) => browser.execute((k) => [...document.querySelectorAll(`#database-work [data-key="${k}"] option`)].map((o) => o.textContent), key);
    const chosen = (key: string) => browser.execute((k) => (document.querySelector(`#database-work [data-key="${k}"]`) as HTMLSelectElement).value, key);
    const choose = (key: string, value: string) =>
      browser.execute(
        (k, v) => {
          const select = document.querySelector<HTMLSelectElement>(`#database-work [data-key="${k}"]`)!;
          select.value = v;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        },
        key,
        value,
      );
    const fieldHeight = () => browser.execute(() => Math.round(document.querySelector("#database-work .database-sql-text")!.getBoundingClientRect().height));
    const fieldFillsPane = () =>
      browser.execute(() => {
        const field = document.querySelector("#database-work .database-sql-text")!.getBoundingClientRect();
        const box = document.querySelector("#database-work .database-query")!.getBoundingClientRect();
        return box.bottom - field.bottom < 24;
      });
    const closeOutput = () => $('#database-work [data-key="close-output"]');
    const dragSplit = (dy: number) => browser.action("pointer").move({ origin: split() }).down().move({ origin: "pointer", x: 0, y: dy }).up().perform();

    async function openQuery() {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount("#database-work tbody tr", 3);
      await add().click();
      await expect(input()).toBeDisplayed();
      await waitForSqlEditor();
    }

    async function runText(sql = text) {
      await setSqlText(sql);
      await run().click();
    }

    it("has the plus at the right end of the strip, a button with a drawn icon and no text", async () => {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount("#database-work tbody tr", 3);
      await expect(add()).toBeDisplayed();
      await expect(add()).toHaveAttribute("aria-label", "新規クエリ");
      await expect(add()).toHaveText("");
      expect(await count(`${strip} [data-key="new-query"] svg`)).toBe(1);
      expect(await browser.execute((s) => document.querySelector(s)!.lastElementChild!.getAttribute("data-key"), strip)).toBe("new-query");
      expect(await stripTabs()).toEqual(["オブジェクト"]);
      expect(await callsOf("database_sql")).toEqual([]);
    });

    it("opens a query tab named 無題 @{database} on the plus, selected, with the caret in the field and nothing called", async () => {
      await openQuery();
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop"]);
      expect(await selectedTabs()).toEqual(["無題 @shop"]);
      await expect(openTab("query-1")).toHaveAttribute("title", "Example direct · shop");
      await expect(closeOf("query-1")).toHaveAttribute("aria-label", "無題 @shopを閉じる");
      await browser.waitUntil(sqlFocused, { timeoutMsg: "the SQL editor was never focused" });
      expect(await sqlText()).toBe("");
      await expect($("#database-work .database-sql-text .cm-content")).toHaveAttribute("aria-label", "SQL");
      expect(await count("#database-work .database-sql-text .cm-gutters")).toBe(1);
      expect(await count("#database-work table.database-tables")).toBe(0);
      expect(await count("#database-work [role='tab']")).toBe(0);
      expect(await count("#database-work [placeholder]")).toBe(0);
      expect(await count("#database-work .database-output, #database-work .database-query-split")).toBe(0);
      expect(await fieldFillsPane()).toBe(true);
      expect(await callsOf("database_sql")).toEqual([]);
      expect(await callsOf("database_tables")).toHaveLength(1);
    });

    it("has the selects of the connection and the database above the field: the open connections and the databases of the one chosen", async () => {
      await openQuery();
      await mock("database_connect", ["app"]);
      await row("p2").click();
      await waitForCount('#database-side-feed [data-key^="p2/d/"]', 1);
      expect(await options("query-connection")).toEqual(["Example direct", "Example tunnel"]);
      expect(await options("query-database")).toEqual(["information_schema", "shop"]);
      expect(await chosen("query-connection")).toBe("p1");
      expect(await chosen("query-database")).toBe("shop");
      await expect($('#database-work [data-key="query-connection"]')).toHaveAttribute("aria-label", "接続");
      await expect($('#database-work [data-key="query-database"]')).toHaveAttribute("aria-label", "データベース");
      const order = await browser.execute(() => [...document.querySelectorAll("#database-work .database-query > *")].map((e) => e.className.split(" ")[0]));
      expect(order).toEqual(["database-sql-toolbar", "database-sql-text"]);
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      const ranOrder = await browser.execute(() => [...document.querySelectorAll("#database-work .database-query > *")].map((e) => e.className.split(" ")[0]));
      expect(ranOrder).toEqual(["database-sql-toolbar", "database-sql-text", "database-query-split", "database-output"]);
      expect(await textsOf("#database-work .database-sql-toolbar button")).toEqual(["実行", "整形"]);
    });

    it("changes the database with its select: the text and the result stay, the tab takes the name, and the run goes to that database", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      await choose("query-database", "information_schema");
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @information_schema"]);
      expect(await sqlText()).toBe(text);
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await chosen("query-database")).toBe("information_schema");
      const command = await mock("database_sql", result);
      await run().click();
      expect(await waitForCalls(command)).toEqual([ran(text, "information_schema")]);
    });

    it("changes the connection with its select: its first database is chosen, and the run goes to that connection", async () => {
      await openQuery();
      await mock("database_connect", ["app", "logs"]);
      await row("p2").click();
      await waitForCount('#database-side-feed [data-key^="p2/d/"]', 2);
      await choose("query-connection", "p2");
      expect(await chosen("query-connection")).toBe("p2");
      expect(await options("query-database")).toEqual(["app", "logs"]);
      expect(await chosen("query-database")).toBe("app");
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @app"]);
      await expect(openTab("query-1")).toHaveAttribute("title", "Example tunnel · app");
      const command = await mock("database_sql", result);
      await runText();
      expect(await waitForCalls(command)).toEqual([ran(text, "app", "p2")]);
    });

    it("starts from what the tree has selected: its database, else the first database of the connection, and the select can change it", async () => {
      await openTree();
      await row("p1/d/information_schema").click();
      await waitForCount("#database-work tbody tr", 3);
      await add().click();
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @information_schema"]);
      await row("p1").click();
      await add().click();
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @information_schema", "無題 @information_schema"]);
      expect(await selectedTabs()).toEqual(["無題 @information_schema"]);
      expect(await chosen("query-database")).toBe("information_schema");
      expect(await callsOf("database_tables")).toHaveLength(1);
    });

    it("keeps the pane with the query when a connection row of the tree is pressed, and the plus still opens a query", async () => {
      await openQuery();
      await row("p1").click();
      await expect(row("p1")).toHaveAttribute("aria-pressed", "true");
      await expect($(strip)).toBeDisplayed();
      await expect(input()).toBeDisplayed();
      await add().click();
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop", "無題 @information_schema"]);
    });

    it("draws the border and the ruled lines and changes the width of a column by its grip, kept when the statement is run again", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      hasBorderAndRuledLines(await lines());
      expect(await count("#database-work .database-grid thead .database-grip")).toBe(3);
      const before = await columnWidths(2);
      await dragGrip(2, 80);
      const sized = await columnWidths(2);
      for (const w of sized) near(w, before[0] + 80);
      await run().click();
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await columnWidths(2)).toEqual(sized);
    });

    it("runs the text as typed with the id, the database and the text, and draws the result as the grid of the records", async () => {
      await openQuery();
      const command = await mock("database_sql", result);
      await runText();
      expect(await waitForCalls(command)).toEqual([ran()]);
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await grid()).toEqual([
        ["1", "Alice", "NULL"],
        ["2", "Bob", "2024-01-02 03:04:05"],
      ]);
      expect(await textsOf("#database-work .database-grid th:not(.rn)")).toEqual(["id", "name", "deleted_at"]);
      expect(await textsOf("#database-work .database-grid tbody td.rn")).toEqual(["1", "2"]);
      const kinds = await browser.execute(() => [...document.querySelectorAll("#database-work .database-grid tbody tr:first-child td.database-cell")].map((td) => (td as HTMLElement).dataset.kind));
      expect(kinds).toEqual(["number", "text", "null"]);
      expect(await count("#database-work .database-note")).toBe(0);
    });

    it("draws the compact Output pane with header, action bar, row-numbered monospace grid and footer (#1649)", async () => {
      await openQuery();
      expect(await count("#database-work .database-output")).toBe(0);
      const command = await mock("database_sql", result);
      await runText();
      await waitForCalls(command);
      await expect(range()).toHaveText("2 行 / 12 ms");
      await expect($("#database-work .database-output-title")).toHaveText("Output");
      await expect($("#database-work .database-output-target")).toHaveText("MySQL · shop");
      const toolsOrder = await browser.execute(() => [...document.querySelectorAll("#database-work .database-output-tools > *")].map((n) => (n as HTMLElement).dataset.key ?? n.className));
      expect(toolsOrder).toEqual(["rerun", "database-sep-v", "copy", "csv"]);
      await expect($('#database-work [data-key="rerun"]')).toHaveAttribute("aria-label", "再実行");
      await expect($('#database-work [data-key="rerun"]')).toBeEnabled();
      await expect($("#database-work .database-output-meta")).toHaveText("12 ms");
      expect(await textsOf("#database-work .database-grid thead th.rn")).toEqual([""]);
      expect(await count("#database-work .database-grid thead th.rn .database-grip")).toBe(0);
      expect(await textsOf("#database-work .database-grid tbody td.rn")).toEqual(["1", "2"]);
      const fonts = await browser.execute(() => {
        const scroller = getComputedStyle(document.querySelector("#database-work .database-sql-text .cm-scroller")!);
        const table = getComputedStyle(document.querySelector("#database-work .database-grid")!);
        return { editorFamily: scroller.fontFamily, editorSize: scroller.fontSize, gridFamily: table.fontFamily, gridSize: table.fontSize };
      });
      expect(fonts.gridFamily).toBe(fonts.editorFamily);
      expect(fonts.gridSize).toBe(fonts.editorSize);
      const rerun = await mock("database_sql", holds);
      await $('#database-work [data-key="rerun"]').click();
      await waitForCalls(rerun);
      await expect($('#database-work [data-key="rerun"]')).toBeDisabled();
      await expect($("#database-work .database-output-meta")).toHaveText("実行中…");
      await release("database_sql", result);
      await expect($('#database-work [data-key="rerun"]')).toBeEnabled();
      await expect($("#database-work .database-output-meta")).toHaveText("12 ms");
    });

    it("shows 実行中… with 実行 off and the old result kept while it runs, and draws the new result after", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      const command = await mock("database_sql", holds);
      await run().click();
      await waitForCalls(command);
      await expect(range()).toHaveText("実行中…");
      await expect(run()).toBeDisabled();
      expect(await count("#database-work .database-grid tbody tr")).toBe(2);
      expect(await sqlText()).toBe(text);
      await release("database_sql", databaseSqlResult(["n"], [[databaseCell("7", "number")]], "1 行 / 5 ms"));
      await expect(range()).toHaveText("1 行 / 5 ms");
      expect(await grid()).toEqual([["7"]]);
      await expect(run()).toBeEnabled();
    });

    it("draws the answer of a run on the tab that ran it when another tab is selected meanwhile", async () => {
      await openQuery();
      const command = await mock("database_sql", holds);
      await runText();
      await waitForCalls(command);
      await add().click();
      expect(await selectedTabs()).toEqual(["無題 @shop"]);
      await release("database_sql", result);
      await expect(range()).not.toExist();
      expect(await sqlText()).toBe("");
      await openTab("query-1").click();
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await sqlText()).toBe(text);
    });

    it("puts the copy at the left of the footer, off before a run and while one runs, and copies the result as Rust made it", async () => {
      await openQuery();
      await stubClipboard();
      const copy = $('#database-work [data-key="copy"]');
      await expect(copy).not.toExist();
      const copied = "id\tname\tdeleted_at\n1\tAlice\tNULL";
      await mock("database_sql", databaseSqlResult(["id", "name", "deleted_at"], [[databaseCell("1", "number"), databaseCell("Alice"), databaseNull]], "2 行 / 12 ms", copied));
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      const toolsOrder = await browser.execute(() => [...document.querySelectorAll("#database-work .database-output-tools > *")].map((n) => (n as HTMLElement).dataset.key ?? n.className));
      expect(toolsOrder).toEqual(["rerun", "database-sep-v", "copy", "csv"]);
      const footOrder = await browser.execute(() => [...document.querySelectorAll("#database-work .database-output-foot > *")].map((n) => (n as HTMLElement).dataset.key ?? n.className));
      expect(footOrder).toEqual(["database-range", "database-output-target"]);
      await expect(copy).toBeEnabled();
      await copy.click();
      await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the clipboard was never written" });
      expect(await copiedTexts()).toEqual([copied]);
      const wait = await mock("database_sql", holds);
      await run().click();
      await waitForCalls(wait);
      await expect(copy).toBeDisabled();
      await release("database_sql", databaseSqlResult([], [], "0 行 / 2 ms"));
      await expect(range()).toHaveText("0 行 / 2 ms");
      await expect(copy).toBeDisabled();
    });

    describe("the CSV file (#1438)", () => {
      const csv = () => $('#database-work [data-key="csv"]');
      const saved = { name: "shop.csv", rows: "12,345" };

      it("puts the button after the copy, not drawn before a run, with an icon and the label as its tooltip, and on for a run of one statement that gave columns", async () => {
        await openQuery();
        await expect(csv()).not.toExist();
        const left = (key: string) => browser.execute((k) => document.querySelector(`#database-work [data-key="${k}"]`)!.getBoundingClientRect().left, key);
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        await expect(csv()).toBeDisplayed();
        await expect(csv()).toHaveAttribute("aria-label", "CSV に書き出す");
        await expect(csv()).toHaveText("");
        expect(await count('#database-work [data-key="csv"] svg')).toBe(1);
        await expect(csv()).toBeEnabled();
        expect(await left("copy")).toBeLessThan(await left("csv"));
        expect(await callsOf("database_sql_csv")).toEqual([]);
      });

      it("sends the text that the shown result was run with, not what the field says now, and tells the file and the rows", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        await setSqlText("DELETE FROM users");
        const command = await mock("database_sql_csv", saved);
        await csv().click();
        expect(await waitForCalls(command)).toEqual([ran()]);
        await expect($(".toast")).toHaveText(expect.stringContaining("shop.csv に 12,345 行を書き出しました"));
        await expect($(CARDS)).not.toExist();
        expect(await callsOf("database_sql")).toHaveLength(1);
        expect(await sqlText()).toBe("DELETE FROM users");
        await expect(csv()).toBeEnabled();
      });

      it("goes to the database and the connection the tab has when it is pressed", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await choose("query-database", "information_schema");
        const command = await mock("database_sql_csv", saved);
        await csv().click();
        expect(await waitForCalls(command)).toEqual([ran(text, "information_schema")]);
      });

      it("is off while the write goes on, and on again when it is done", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        const command = await mock("database_sql_csv", holds);
        await csv().click();
        await waitForCalls(command);
        await expect(csv()).toBeDisabled();
        await expect(run()).toBeEnabled();
        await release("database_sql_csv", saved);
        await expect($(".toast")).toHaveText(expect.stringContaining("shop.csv"));
        await expect(csv()).toBeEnabled();
      });

      it("is off while a run goes on", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(csv()).toBeEnabled();
        const wait = await mock("database_sql", holds);
        await run().click();
        await waitForCalls(wait);
        await expect(csv()).toBeDisabled();
        await release("database_sql", result);
        await expect(csv()).toBeEnabled();
      });

      it("is off for a run of more than one statement, for a statement with no column, and for an error", async () => {
        await openQuery();
        await mock("database_sql", databaseSqlRun([databaseSqlStatement(["n"], [[databaseCell("1", "number")]]), databaseSqlStatement(["n"], [[databaseCell("2", "number")]])]));
        await runText("SELECT 1; SELECT 2");
        await expect(range()).toHaveText("1 行 / 3 ms");
        await expect(csv()).toBeDisabled();
        await mock("database_sql", databaseSqlResult([], [], "3 行を変更 / 12 ms"));
        await runText("UPDATE users SET name = 'x'");
        await expect(range()).toHaveText("3 行を変更 / 12 ms");
        await expect(csv()).toBeDisabled();
        await mock("database_sql", databaseSqlRun([databaseSqlStatement(["n"], [[databaseCell("1", "number")]])], "列が見つかりません (1054): Unknown column 'x'"));
        await runText("SELECT 1; SELECT x");
        await waitForCard("列が見つかりません");
        await expect(csv()).toBeDisabled();
        await mock("database_sql", rejects("SQL を入力してください"));
        await mock("database_connections", ["p1"]);
        await runText("");
        await waitForCalls("database_sql");
        await expect(csv()).not.toExist();
        expect(await callsOf("database_sql_csv")).toEqual([]);
      });

      it("shows nothing when the save dialog is cancelled", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        const command = await mock("database_sql_csv", null);
        await csv().click();
        await waitForCalls(command);
        await browser.pause(300);
        await expect($(".toast")).not.toBeDisplayed();
        await expect($(CARDS)).not.toExist();
        await expect(csv()).toBeEnabled();
      });

      it("shows the failure as a card, with no toast and the result kept", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        const message = "/Users/example/shop.csv を書けません: Permission denied";
        const command = await mock("database_sql_csv", rejects(message));
        await mock("database_connections", ["p1"]);
        await csv().click();
        await waitForCalls(command);
        await expect($(CARD)).toHaveText(message);
        await expect($(".toast")).not.toBeDisplayed();
        await expect(range()).toHaveText("2 行 / 12 ms");
        expect(await count("#database-work .database-grid tbody tr")).toBe(2);
        await expect(csv()).toBeEnabled();
      });

      it("closes the tree of a connection that the write shows lost", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        await mock("database_sql_csv", rejects(lost));
        await mock("database_connections", []);
        await csv().click();
        await waitForCalls("database_sql_csv");
        await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
        await expect(dot("p1")).toHaveAttribute("data-state", "closed");
      });
    });

    it("says under the table that the rows were cut, as Rust worded it", async () => {
      await openQuery();
      const cut = "先頭の 1,000 行だけを表示しています（残りは読み込んでいません） / 120 ms";
      const rows = Array.from({ length: 1000 }, (_, i) => [databaseCell(String(i + 1), "number")]);
      await mock("database_sql", databaseSqlResult(["n"], rows, cut));
      await runText("SELECT n FROM numbers");
      await expect(range()).toHaveText(cut);
      expect(await count("#database-work .database-grid tbody tr")).toBe(1000);
    });

    it("draws only the line for a statement with no row", async () => {
      await openQuery();
      await mock("database_sql", databaseSqlResult([], [], "0 行 / 2 ms"));
      await runText("SET @a = 1");
      await expect(range()).toHaveText("0 行 / 2 ms");
      expect(await count("#database-work .database-grid")).toBe(0);
      expect(await count("#database-work .database-note")).toBe(0);
    });

    it("draws the rows a write changed as the footer, as Rust worded it, with no grid and the copy off", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      const command = await mock("database_sql", databaseSqlResult([], [], "3 行を変更 / 12 ms"));
      await runText("UPDATE users SET name = 'x' WHERE id < 4");
      expect(await waitForCalls(command)).toEqual([ran("UPDATE users SET name = 'x' WHERE id < 4")]);
      await expect(range()).toHaveText("3 行を変更 / 12 ms");
      expect(await count("#database-work .database-grid")).toBe(0);
      expect(await count("#database-work .database-note")).toBe(0);
      await expect($('#database-work [data-key="copy"]')).toBeDisabled();
    });

    describe("more than one statement (D-6)", () => {
      const resultTabs = () => textsOf("#database-work .database-result-tabs [role='tab']");
      const resultSelected = () => browser.execute(() => [...document.querySelectorAll("#database-work .database-result-tabs [aria-selected='true']")].map((e) => e.textContent));
      const resultTab = (i: number) => $(`#database-work [data-key="result-${i}"]`);
      const text3 = "UPDATE users SET name = 'x' WHERE id = 1; SELECT id, name FROM users; SELECT COUNT(*) AS n FROM users;";
      const three = databaseSqlRun([
        databaseSqlStatement([], [], "1 行を変更 / 3 ms", "", "1 行を変更"),
        databaseSqlStatement(["id", "name"], [[databaseCell("1", "number"), databaseCell("x")], [databaseCell("2", "number"), databaseCell("Bob")]], "2 行 / 4 ms", "id\tname\n1\tx\n2\tBob"),
        databaseSqlStatement(["n"], [[databaseCell("2", "number")]], "1 行 / 5 ms", "n\n2"),
      ]);

      it("sends the text as typed, opens on the last result, and draws a tab for each statement", async () => {
        await openQuery();
        const command = await mock("database_sql", three);
        await runText(text3);
        expect(await waitForCalls(command)).toEqual([ran(text3)]);
        await expect(range()).toHaveText("1 行 / 5 ms");
        expect(await resultTabs()).toEqual(["1: 1 行を変更", "2: 2 行", "3: 1 行"]);
        expect(await resultSelected()).toEqual(["3: 1 行"]);
        expect(await grid()).toEqual([["2"]]);
        expect(await textsOf("#database-work .database-grid th:not(.rn)")).toEqual(["n"]);
        expect(await count("#database-work .database-note")).toBe(0);
      });

      it("draws the grid, the footer and the copy of the tab that is pressed, calling nothing", async () => {
        await openQuery();
        await stubClipboard();
        await mock("database_sql", three);
        await runText(text3);
        await expect(range()).toHaveText("1 行 / 5 ms");
        await resultTab(1).click();
        await expect(range()).toHaveText("2 行 / 4 ms");
        expect(await resultSelected()).toEqual(["2: 2 行"]);
        expect(await grid()).toEqual([
          ["1", "x"],
          ["2", "Bob"],
        ]);
        await $('#database-work [data-key="copy"]').click();
        await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the clipboard was never written" });
        expect(await copiedTexts()).toEqual(["id\tname\n1\tx\n2\tBob"]);
        await resultTab(0).click();
        await expect(range()).toHaveText("1 行を変更 / 3 ms");
        expect(await count("#database-work .database-grid")).toBe(0);
        await expect($('#database-work [data-key="copy"]')).toBeDisabled();
        expect(await callsOf("database_sql")).toHaveLength(1);
      });

      it("has the tab of the statement that failed after the ones that ran, selected, with its words on a card", async () => {
        await openQuery();
        const message = "2 文目: 列が見つかりません (1054): Unknown column 'nam' in 'field list'";
        await mock("database_sql", databaseSqlRun([databaseSqlStatement([], [], "1 行を変更 / 3 ms", "", "1 行を変更")], message));
        await runText("UPDATE users SET plan = 'pro'; SELECT nam FROM users; SELECT 3");
        await waitForCard(message);
        expect(await count("#database-work .database-note")).toBe(0);
        expect(await resultTabs()).toEqual(["1: 1 行を変更", "2: エラー"]);
        expect(await resultSelected()).toEqual(["2: エラー"]);
        await expect(resultTab(1)).toHaveAttribute("data-failed", "true");
        await expect(range()).toHaveText("");
        await expect($('#database-work [data-key="copy"]')).toBeDisabled();
        await resultTab(0).click();
        await expect(range()).toHaveText("1 行を変更 / 3 ms");
        await waitForCount(CARDS, 0);
        await resultTab(1).click();
        await waitForCard(message);
      });

      it("draws no tabs for one statement, and a failure of the only statement as the error with no tab", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        expect(await count("#database-work .database-result-tabs")).toBe(0);
        await mock("database_sql", databaseSqlRun([], "列が見つかりません (1054): Unknown column 'x' in 'field list'"));
        await runText("SELECT x FROM users");
        await waitForCard("列が見つかりません (1054): Unknown column 'x' in 'field list'");
        expect(await count("#database-work .database-result-tabs")).toBe(0);
        expect(await count("#database-work .database-grid")).toBe(0);
        await expect(run()).toBeEnabled();
      });

      it("keeps the tabs of each query tab, and opens on the last result again after a run", async () => {
        await openQuery();
        await mock("database_sql", three);
        await runText(text3);
        await resultTab(0).click();
        await add().click();
        expect(await count("#database-work .database-result-tabs")).toBe(0);
        await openTab("query-1").click();
        expect(await resultSelected()).toEqual(["1: 1 行を変更"]);
        await run().click();
        await expect(range()).toHaveText("1 行 / 5 ms");
        expect(await resultSelected()).toEqual(["3: 1 行"]);
      });
    });

    it("shows the error of MySQL on a card, drops the old result, keeps the text and the connection, and runs again", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      const message = "MySQL サーバーが読み取り専用のため、データを書き換える文は実行できません (1290): The MySQL server is running with the --read-only option so it cannot execute this statement";
      await mock("database_sql", rejects(message));
      await mock("database_connections", ["p1"]);
      await setSqlText("DELETE FROM users");
      await run().click();
      await waitForCalls("database_sql");
      await waitForCard(message);
      expect(await count("#database-work .database-grid")).toBe(0);
      await expect(range()).not.toExist();
      expect(await sqlText()).toBe("DELETE FROM users");
      await expect(dot("p1")).toHaveAttribute("data-state", "connected");
      await expect(run()).toBeEnabled();
      const again = await mock("database_sql", result);
      await runText();
      expect(await waitForCalls(again)).toEqual([ran()]);
      await expect(range()).toHaveText("2 行 / 12 ms");
      await waitForCount(CARDS, 0);
    });

    it("closes the tree of a connection that the run shows lost, with its query tabs, and says why on a card", async () => {
      await openQuery();
      await mock("database_sql", rejects(lost));
      await mock("database_connections", []);
      await runText();
      await waitForCalls("database_sql");
      await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
      await waitForCard(lost);
      expect(await notes()).toEqual([]);
      await expect(dot("p1")).toHaveAttribute("data-state", "closed");
      expect(await count("#database-work > *")).toBe(0);
      await expect($(strip)).not.toBeDisplayed();
    });

    it("sends a field that is empty as it is, and shows the refusal of Rust", async () => {
      await openQuery();
      await mock("database_sql", rejects("SQL を入力してください"));
      await mock("database_connections", ["p1"]);
      await run().click();
      expect(await waitForCalls("database_sql")).toEqual([ran("")]);
      await waitForCard("SQL を入力してください");
    });

    it("has no other control on a query than the toolbar (実行, 整形 and the two selects), the output's close button and tools (rerun, copy and CSV), the line, and the CodeMirror 6 SQL editor", async () => {
      await openQuery();
      expect(await textsOf("#database-work button")).toEqual(["実行", "整形"]);
      expect(await count("#database-work select")).toBe(2);
      expect(await count("#database-work input, #database-work textarea")).toBe(0);
      expect(await count("#database-work .database-sql-text .cm-content[contenteditable='true']")).toBe(1);
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await textsOf("#database-work button")).toEqual(["実行", "整形", "", "", "", ""]);
      await expect(split()).toHaveAttribute("role", "separator");
    });

    it("highlights MySQL syntax in the SQL editor, formats with 整形 (undoable), and shows a card while keeping text on a parse error (#1648)", async () => {
      await openQuery();
      await setSqlText("select id,name from users where id=1");
      await browser.waitUntil(async () => (await count("#database-work .database-sql-text .tok-keyword")) > 0, { timeoutMsg: "MySQL syntax was never highlighted" });
      await format().click();
      const expected = "select\n  id,\n  name\nfrom\n  users\nwhere\n  id = 1";
      await browser.waitUntil(async () => (await sqlText()) === expected, { timeoutMsg: "SQL was never formatted" });
      await browser.execute(() => {
        const content = document.querySelector<HTMLElement>("#database-work .database-sql-text .cm-content")!;
        content.focus();
        content.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: true, bubbles: true, cancelable: true }));
      });
      await browser.waitUntil(async () => (await sqlText()) === "select id,name from users where id=1", { timeoutMsg: "Undo did not restore unformatted SQL" });
      await setSqlText('SELECT "unclosed');
      await format().click();
      await waitForCard("SQL を整形できません");
      expect(await sqlText()).toBe('SELECT "unclosed');
    });

    describe("completion", () => {
      const schema = databaseSchema(
        databaseSchemaTable("users", [
          ["id", "bigint"],
          ["email", "varchar"],
        ]),
        databaseSchemaTable("orders", [
          ["id", "bigint"],
          ["user_id", "bigint"],
        ]),
      );
      const popup = "#database-work .database-sql-text .cm-tooltip-autocomplete";
      // `database_schema` is mocked before the field is made.
      // `open` is set after the page was booted, which forgets every mock.
      async function startQueryWithSchema(answer: unknown, open?: string[]) {
        await openTree();
        await row("p1/d/shop").click();
        await waitForCount("#database-work tbody tr", 3);
        const command = await mock("database_schema", answer);
        if (open) await mock("database_connections", open);
        await add().click();
        return command;
      }
      async function openQueryWithSchema(answer: unknown, open?: string[]) {
        const command = await startQueryWithSchema(answer, open);
        await waitForSqlEditor();
        return command;
      }
      const typeAtEnd = async (value: string) => {
        await setSqlText(value);
        await browser.execute((once) => {
          if (!window.__e2e_once__(once)) return;
          const dom = document.querySelector("#database-work .database-sql-text .cm-editor");
          const editor = window.__e2e_editors__.find((e) => e.dom === dom)!;
          const lines = editor.text().split("\n");
          editor.goTo(lines.length - 1, lines[lines.length - 1].length);
        }, onceId());
      };
      const complete = () =>
        browser.execute((once) => {
          if (!window.__e2e_once__(once)) return;
          const content = document.querySelector<HTMLElement>("#database-work .database-sql-text .cm-content")!;
          content.focus();
          content.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", keyCode: 32, ctrlKey: true, bubbles: true, cancelable: true }));
        }, onceId());
      const candidates = () =>
        browser.execute(
          (p) =>
            [...document.querySelectorAll(`${p} li`)].map((li) => ({
              label: li.querySelector(".cm-completionLabel")?.textContent ?? "",
              detail: li.querySelector(".cm-completionDetail")?.textContent ?? "",
              badge: getComputedStyle(li.querySelector(".cm-completionIcon")!, "::after").content,
            })),
          popup,
        );
      // Asks again until the candidate is there: the tables come after the field is made.
      const completeUntil = (label: string) =>
        browser.waitUntil(
          async () => {
            await complete();
            await browser.pause(150);
            return (await candidates()).some((c) => c.label === label);
          },
          { timeoutMsg: `${label} was never offered` },
        );

      it("reads the tables of the database of a query tab once, again for another database, and not again for one it has read", async () => {
        const command = await openQueryWithSchema(schema);
        expect(await waitForCalls(command)).toEqual([{ id: "p1", database: "shop" }]);
        await add().click();
        await waitForSqlEditor();
        await choose("query-database", "information_schema");
        expect(await waitForCalls(command, 2)).toEqual([
          { id: "p1", database: "shop" },
          { id: "p1", database: "information_schema" },
        ]);
        await choose("query-database", "shop");
        await browser.pause(300);
        expect(await callsOf(command)).toHaveLength(2);
      });

      it("offers the tables of the database with its name beside each, in a popup that is drawn and not cut off", async () => {
        await openQueryWithSchema(schema);
        await typeAtEnd("SELECT * FROM us");
        await completeUntil("users");
        expect((await candidates()).find((c) => c.label === "users")).toEqual({ label: "users", detail: "shop", badge: '"T"' });
        const drawn = await browser.execute((p) => {
          const li = document.querySelector(`${p} li`)!;
          const r = li.getBoundingClientRect();
          return r.width > 0 && li.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }, popup);
        expect(drawn).toBe(true);
      });

      it("takes the candidate with Enter or Tab and closes the popup with Escape", async () => {
        await openQueryWithSchema(schema);
        await typeAtEnd("SELECT * FROM us");
        await completeUntil("users");
        await browser.keys("Enter");
        await browser.waitUntil(async () => (await sqlText()) === "SELECT * FROM users", { timeoutMsg: "Enter never took the candidate" });
        await browser.waitUntil(async () => (await count(popup)) === 0, { timeoutMsg: "the popup never closed" });
        await typeAtEnd("SELECT * FROM ord");
        await completeUntil("orders");
        await browser.keys("Tab");
        await browser.waitUntil(async () => (await sqlText()) === "SELECT * FROM orders", { timeoutMsg: "Tab never took the candidate" });
        await typeAtEnd("SELECT * FROM us");
        await completeUntil("users");
        await browser.keys("Escape");
        await browser.waitUntil(async () => (await count(popup)) === 0, { timeoutMsg: "Escape never closed the popup" });
        expect(await sqlText()).toBe("SELECT * FROM us");
      });

      it("offers the columns of a table after its name or its alias, with the data type beside each", async () => {
        await openQueryWithSchema(schema);
        await typeAtEnd("SELECT * FROM users u WHERE u.");
        await completeUntil("email");
        const columns = (await candidates()).sort((a, b) => a.label.localeCompare(b.label));
        expect(columns).toEqual([
          { label: "email", detail: "varchar", badge: '"C"' },
          { label: "id", detail: "bigint", badge: '"C"' },
        ]);
        await typeAtEnd("SELECT orders.");
        await completeUntil("user_id");
        expect((await candidates()).map((c) => c.label).sort()).toEqual(["id", "user_id"]);
      });

      it("offers MySQL's keywords in capitals with a table that has none", async () => {
        await openQueryWithSchema(databaseSchema());
        await typeAtEnd("sel");
        await completeUntil("SELECT");
        expect((await candidates()).find((c) => c.label === "SELECT")).toEqual({ label: "SELECT", detail: "", badge: '"K"' });
      });

      it("shows the popup while the owner types", async () => {
        await openQueryWithSchema(schema);
        await waitForCalls("database_schema");
        await typeAtEnd("SELECT * FROM ");
        await browser.keys(["u", "s"]);
        await browser.waitUntil(async () => (await candidates()).some((c) => c.label === "users"), { timeoutMsg: "the popup never came while typing" });
      });

      it("goes on with the keywords when the tables cannot be read and Rust still holds the connection, shows no card, and asks again for the next field", async () => {
        const command = await openQueryWithSchema(rejects("MySQL がエラーを返しました (1142): SELECT command denied"), ["p1"]);
        expect(await waitForCalls(command)).toHaveLength(1);
        await waitForCalls("database_connections");
        await typeAtEnd("sel");
        await completeUntil("SELECT");
        expect(await count(CARDS)).toBe(0);
        await expect(dot("p1")).toHaveAttribute("data-state", "connected");
        await add().click();
        await waitForSqlEditor();
        expect(await waitForCalls(command, 2)).toHaveLength(2);
      });

      it("closes the tree of a connection that the read of the tables shows lost, with its query tabs, and says why on a card", async () => {
        const command = await startQueryWithSchema(rejects(lost), []);
        await waitForCalls(command);
        await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
        await waitForCard(lost);
        expect(await notes()).toEqual([]);
        await expect(dot("p1")).toHaveAttribute("data-state", "closed");
        expect(await count("#database-work > *")).toBe(0);
        await expect($(strip)).not.toBeDisplayed();
      });

      it("reads the tables again after the connection was disconnected and opened again", async () => {
        const command = await openQueryWithSchema(schema);
        await waitForCalls(command);
        await pickFromMenu("p1", "切断");
        await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
        await row("p1").click();
        await waitForCount('#database-side-feed [data-key^="p1/d/"]', 2);
        await row("p1/d/shop").click();
        await waitForCount("#database-work tbody tr", 3);
        await add().click();
        await waitForSqlEditor();
        expect(await waitForCalls(command, 2)).toEqual([
          { id: "p1", database: "shop" },
          { id: "p1", database: "shop" },
        ]);
      });
    });

    it("keeps the text and the result of each query in its own tab", async () => {
      await openQuery();
      const command = await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await callsOf(command)).toEqual([ran()]);
      await add().click();
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop", "無題 @shop"]);
      expect(await selectedTabs()).toEqual(["無題 @shop"]);
      await expect(openTab("query-2")).toHaveAttribute("aria-selected", "true");
      await waitForSqlEditor();
      expect(await sqlText()).toBe("");
      await expect(range()).not.toExist();
      expect(await count("#database-work .database-grid")).toBe(0);
      await setSqlText("SELECT 2");
      await openTab("query-1").click();
      expect(await sqlText()).toBe(text);
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await grid()).toHaveLength(2);
      await openTab("query-2").click();
      expect(await sqlText()).toBe("SELECT 2");
      await expect(range()).not.toExist();
      const second = await mock("database_sql", databaseSqlResult(["n"], [[databaseCell("2", "number")]], "1 行 / 1 ms"));
      await run().click();
      await expect(range()).toHaveText("1 行 / 1 ms");
      await openTab("query-1").click();
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await callsOf(second)).toEqual([ran("SELECT 2")]);
    });

    it("keeps a query when the table list or the tab of a table is selected and comes back to it, calling nothing", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      await $(`${strip} [data-key="open-objects"]`).click();
      expect(await count("#database-work table.database-tables")).toBe(1);
      expect(await count("#database-work .database-sql-text")).toBe(0);
      await mock("database_records", databaseRecords(["id"], [[databaseCell("1", "number")]]));
      await row("p1/d/shop/t/users").click();
      await waitForCalls("database_records");
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop", "users"]);
      await openTab("query-1").click();
      expect(await sqlText()).toBe(text);
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await callsOf("database_sql")).toHaveLength(1);
      expect(await callsOf("database_records")).toHaveLength(1);
    });

    it("closes a query tab with its button, calling nothing, drops its text, and selects オブジェクト when it was the selected one", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      await add().click();
      await closeOf("query-2").click();
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop"]);
      expect(await selectedTabs()).toEqual(["オブジェクト"]);
      expect(await count("#database-work table.database-tables")).toBe(1);
      await closeOf("query-1").click();
      expect(await stripTabs()).toEqual(["オブジェクト"]);
      await add().click();
      await expect(openTab("query-3")).toHaveAttribute("aria-selected", "true");
      await waitForSqlEditor();
      expect(await sqlText()).toBe("");
      await expect(range()).not.toExist();
      expect(await callsOf("database_sql")).toHaveLength(1);
    });

    it("keeps the selected query when another tab is closed", async () => {
      await openQuery();
      await add().click();
      await closeOf("query-1").click();
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop"]);
      expect(await selectedTabs()).toEqual(["無題 @shop"]);
      await expect(input()).toBeDisplayed();
    });

    it("changes the height of the field by dragging the line between the field and the result, held to a lower limit, kept by the tab", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      const before = await fieldHeight();
      await dragSplit(50);
      near(await fieldHeight(), before + 50);
      const grown = await fieldHeight();
      await run().click();
      await waitForCalls("database_sql", 2);
      expect(await fieldHeight()).toBe(grown);
      await dragSplit(-300);
      const least = await fieldHeight();
      expect(least).toBeLessThan(before);
      expect(least).toBeGreaterThanOrEqual(90);
      await dragSplit(50);
      near(await fieldHeight(), least + 50);
      expect(await callsOf("database_sql")).toHaveLength(2);
    });

    describe("the Output pane opens on a run and closes (D-6)", () => {
      it("draws no Output and no line before a run, and gives the whole pane to the field", async () => {
        await openQuery();
        expect(await count("#database-work .database-output, #database-work .database-query-split")).toBe(0);
        expect(await fieldFillsPane()).toBe(true);
      });

      it("opens the Output and the line on a run, with the field taller than the Output at first (60/40 split)", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        await expect(split()).toBeDisplayed();
        expect(await fieldFillsPane()).toBe(false);
        const heights = await browser.execute(() => ({
          field: Math.round(document.querySelector("#database-work .database-sql-text")!.getBoundingClientRect().height),
          output: Math.round(document.querySelector("#database-work .database-output")!.getBoundingClientRect().height),
        }));
        expect(heights.field).toBeGreaterThan(heights.output);
      });

      it("closes with the button at the right of its header, keeps the result for the next run, and gives the pane back to the field", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        await expect(closeOutput()).toHaveAttribute("aria-label", "Output を閉じる");
        await expect(closeOutput()).toHaveText("");
        expect(await count('#database-work [data-key="close-output"] svg')).toBe(1);
        await closeOutput().click();
        expect(await count("#database-work .database-output, #database-work .database-query-split")).toBe(0);
        expect(await fieldFillsPane()).toBe(true);
        expect(await sqlText()).toBe(text);
        expect(await callsOf("database_sql")).toHaveLength(1);
        await run().click();
        await expect(range()).toHaveText("2 行 / 12 ms");
        expect(await fieldFillsPane()).toBe(false);
      });

      it("keeps the dragged height of the field across a close and a run", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        const before = await fieldHeight();
        await dragSplit(40);
        const grown = await fieldHeight();
        near(grown, before + 40);
        await closeOutput().click();
        await run().click();
        await expect(range()).toHaveText("2 行 / 12 ms");
        expect(await fieldHeight()).toBe(grown);
      });

      it("opens and closes the Output of each query tab on its own", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        await add().click();
        await waitForSqlEditor();
        expect(await count("#database-work .database-output")).toBe(0);
        await openTab("query-1").click();
        await expect(range()).toHaveText("2 行 / 12 ms");
        await closeOutput().click();
        await openTab("query-2").click();
        expect(await count("#database-work .database-output")).toBe(0);
        await openTab("query-1").click();
        expect(await count("#database-work .database-output")).toBe(0);
      });

      it("opens no Output for a run that only failed, and shows the error on a card", async () => {
        await openQuery();
        await mock("database_sql", databaseSqlRun([], "列が見つかりません (1054): Unknown column 'x' in 'field list'"));
        await runText("SELECT x FROM users");
        await waitForCard("列が見つかりません (1054): Unknown column 'x' in 'field list'");
        expect(await count("#database-work .database-output, #database-work .database-query-split")).toBe(0);
        expect(await fieldFillsPane()).toBe(true);
      });

      it("closes an Output that an earlier run opened when the next run only failed, and opens it again for a run that gave results", async () => {
        await openQuery();
        await mock("database_sql", result);
        await runText();
        await expect(range()).toHaveText("2 行 / 12 ms");
        await mock("database_sql", rejects("SQL を入力してください"));
        await mock("database_connections", ["p1"]);
        await run().click();
        await waitForCard("SQL を入力してください");
        expect(await count("#database-work .database-output")).toBe(0);
        await mock("database_sql", result);
        await run().click();
        await expect(range()).toHaveText("2 行 / 12 ms");
      });

      it("keeps the Output for a run of several statements that failed after some ran", async () => {
        await openQuery();
        await mock("database_sql", databaseSqlRun([databaseSqlStatement(["n"], [[databaseCell("1", "number")]])], "2 文目: 列が見つかりません (1054): Unknown column 'x'"));
        await runText("SELECT 1; SELECT x");
        await waitForCard("列が見つかりません");
        expect(await count("#database-work .database-output")).toBe(1);
      });
    });

    it("keeps the height of the field in each tab", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      const before = await fieldHeight();
      await dragSplit(40);
      near(await fieldHeight(), before + 40);
      const grown = await fieldHeight();
      await add().click();
      await waitForSqlEditor();
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      expect(await fieldHeight()).toBe(before);
      await openTab("query-1").click();
      expect(await fieldHeight()).toBe(grown);
    });

    it("changes the height of the field with the arrow keys on the line", async () => {
      await openQuery();
      await mock("database_sql", result);
      await runText();
      await expect(range()).toHaveText("2 行 / 12 ms");
      const before = await fieldHeight();
      await browser.execute(() => document.querySelector<HTMLElement>('#database-work [data-key="query-split"]')!.focus());
      await browser.keys("ArrowDown");
      near(await fieldHeight(), before + 24);
      await browser.keys("ArrowUp");
      near(await fieldHeight(), before);
    });

    it("has no tab SQL inside a database and a table, and no tabs on the table list", async () => {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount("#database-work tbody tr", 3);
      expect(await count("#database-work [role='tab'], #database-work .database-tabs, #database-work [data-tab]")).toBe(0);
      expect(await count("#database-work textarea, #database-work .database-sql-text")).toBe(0);
      await mock("database_records", databaseRecords(["id"], [[databaseCell("1", "number")]]));
      await row("p1/d/shop/t/users").click();
      await waitForCalls("database_records");
      expect(await textsOf("#database-work [role='tab']")).toEqual(["レコード", "構造"]);
      expect(await count('#database-work [data-tab="sql"], #database-work textarea, #database-work .database-sql-text')).toBe(0);
      expect(await callsOf("database_sql")).toEqual([]);
    });

    it("closes the query tabs of a connection that is disconnected, and keeps those of another connection", async () => {
      await openQuery();
      await mock("database_connect", ["app"]);
      await row("p2").click();
      await waitForCount('#database-side-feed [data-key^="p2/d/"]', 1);
      await add().click();
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop", "無題 @app"]);
      await mock("database_disconnect", null);
      await pickFromMenu("p2", "切断");
      await waitForCount('#database-side-feed [data-key^="p2/d/"]', 0);
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop"]);
      expect(await selectedTabs()).toEqual(["オブジェクト"]);
      await pickFromMenu("p1", "切断");
      await expect($(strip)).not.toBeDisplayed();
    });
  });

  it("draws only the title for a database with no table", async () => {
    await openTree([]);
    await row("p1/d/shop").click();
    await waitForCalls("database_tables");
    await expect($("#database-work h3")).toHaveText("shop");
    expect(await count("#database-work table")).toBe(0);
    expect(await count("#database-work .database-note")).toBe(0);
    expect(await count('#database-side-feed [data-key^="p1/d/shop/t/"]')).toBe(0);
  });

  describe("menu of a database", () => {
    const waitForSqlEditor = () => waitForCount("#database-work .database-sql-text .cm-content", 1);
    const sqlText = () =>
      browser.execute(() => {
        const dom = document.querySelector("#database-work .database-sql-text .cm-editor");
        return window.__e2e_editors__.find((editor) => editor.dom === dom)?.text() ?? "";
      });
    const setSqlText = async (value: string) => {
      await waitForSqlEditor();
      await browser.execute(
        (v, once) => {
          if (!window.__e2e_once__(once)) return;
          const dom = document.querySelector("#database-work .database-sql-text .cm-editor");
          window.__e2e_editors__.find((editor) => editor.dom === dom)?.edit(v);
        },
        value,
        onceId(),
      );
    };
    const sqlFocused = () => browser.execute(() => document.activeElement === document.querySelector("#database-work .database-sql-text .cm-content"));
    const run = () => $('#database-work [data-key="run"]');
    const result = databaseSqlResult(["id"], [[databaseCell("1", "number")]], "1 行 / 3 ms");
    const text = "SELECT id FROM users";
    const ran = (sql = text, database = "shop") => ({ id: "p1", database, sql });
    const strip = "#database-work-tabs";
    const stripTabs = () => textsOf(`${strip} [role="tab"]`);
    const selectedTabs = () => browser.execute((s) => [...document.querySelectorAll(`${s} [role="tab"][aria-selected="true"]`)].map((e) => e.textContent), strip);
    const pickDb = async (key: string, item: 1 | 2) => {
      await rightPress(key);
      await $(`.menu button[role="menuitem"]:nth-child(${item})`).click();
    };
    async function openShop() {
      await openTree();
      await row("p1/d/shop").click();
      await waitForCount("#database-work tbody tr", 3);
    }

    it("opens the menu of a database row at the pointer with 新規クエリ and データベースを閉じる, selecting and calling nothing, and has none on a table row", async () => {
      await openShop();
      await rightPress("p1/d/information_schema", { x: 130, y: 100 });
      await expect($('.menu[role="menu"]')).toBeDisplayed();
      expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["新規クエリ", "データベースを閉じる"]);
      expect(await count('.menu button[role="menuitem"] svg')).toBe(2);
      const at = await browser.execute(() => {
        const r = document.querySelector(".menu")!.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top) };
      });
      expect(at).toEqual({ x: 130, y: 100 });
      await expect(row("p1/d/information_schema")).toHaveAttribute("aria-pressed", "false");
      await expect(row("p1/d/shop")).toHaveAttribute("aria-pressed", "true");
      await browser.keys("Escape");
      await expect($(".menu")).not.toExist();
      await rightPress("p1/d/shop/t/users");
      expect(await count(".menu")).toBe(0);
      expect(await callsOf("database_tables")).toHaveLength(1);
      expect(await callsOf("database_disconnect")).toEqual([]);
    });

    it("opens a query tab of the database on 新規クエリ with an empty field, no result and the caret in it, selecting the row and calling nothing", async () => {
      await openShop();
      await pickDb("p1/d/shop", 1);
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop"]);
      expect(await selectedTabs()).toEqual(["無題 @shop"]);
      await expect(row("p1/d/shop")).toHaveAttribute("aria-pressed", "true");
      await waitForSqlEditor();
      expect(await sqlText()).toBe("");
      expect(await count("#database-work .database-output")).toBe(0);
      expect(await count("#database-work .database-grid")).toBe(0);
      await browser.waitUntil(sqlFocused, { timeoutMsg: "the SQL editor was never focused" });
      expect(await callsOf("database_sql")).toEqual([]);
      expect(await callsOf("database_tables")).toHaveLength(1);
    });

    it("opens a tab of its own on each 新規クエリ, with the text of the one before kept in it, and keeps the tab of a table that is open", async () => {
      await openShop();
      await mock("database_records", databaseRecords(["id"], [[databaseCell("1", "number")]]));
      await row("p1/d/shop/t/users").click();
      await waitForCalls("database_records");
      await pickDb("p1/d/shop", 1);
      await setSqlText(text);
      await pickDb("p1/d/shop", 1);
      expect(await stripTabs()).toEqual(["オブジェクト", "users", "無題 @shop", "無題 @shop"]);
      expect(await selectedTabs()).toEqual(["無題 @shop"]);
      await waitForSqlEditor();
      expect(await sqlText()).toBe("");
      await $(`${strip} [data-key="open-query-1"]`).click();
      expect(await sqlText()).toBe(text);
    });

    it("opens a new query on a database that is not open, without reading its tables, and runs on that database", async () => {
      await openTree();
      await pickDb("p1/d/information_schema", 1);
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @information_schema"]);
      await expect(row("p1/d/information_schema")).toHaveAttribute("aria-pressed", "true");
      await expect(row("p1/d/information_schema")).toHaveAttribute("aria-expanded", "false");
      expect(await callsOf("database_tables")).toEqual([]);
      const command = await mock("database_sql", result);
      await setSqlText(text);
      await run().click();
      expect(await waitForCalls(command)).toEqual([ran(text, "information_schema")]);
      await expect($("#database-work .database-range")).toHaveText("1 行 / 3 ms");
    });

    it("closes the tree of the database on データベースを閉じる, keeps the connection, and empties the pane that showed it", async () => {
      await openShop();
      await pickDb("p1/d/shop", 2);
      await expect(row("p1/d/shop")).toHaveAttribute("aria-expanded", "false");
      expect(await count('#database-side-feed [data-key^="p1/d/shop/t/"]')).toBe(0);
      await expect(dot("p1")).toHaveAttribute("data-state", "connected");
      expect(await count("#database-work > *")).toBe(0);
      await expect(row("p1")).toHaveAttribute("aria-pressed", "true");
      expect(await callsOf("database_disconnect")).toEqual([]);
      expect(await callsOf("database_tables")).toHaveLength(1);
      await row("p1/d/shop").click();
      await waitForCalls("database_tables", 2);
      await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 3);
      await waitForCount("#database-work tbody tr", 3);
    });

    it("keeps the query tabs of a database on データベースを閉じる, which closes the tabs of its tables only", async () => {
      await openShop();
      await mock("database_records", databaseRecords(["id"], [[databaseCell("1", "number")]]));
      await row("p1/d/shop/t/users").click();
      await waitForCalls("database_records");
      await pickDb("p1/d/shop", 1);
      await setSqlText(text);
      await pickDb("p1/d/shop", 2);
      await expect(row("p1/d/shop")).toHaveAttribute("aria-expanded", "false");
      expect(await stripTabs()).toEqual(["オブジェクト", "無題 @shop"]);
      expect(await selectedTabs()).toEqual(["無題 @shop"]);
      expect(await sqlText()).toBe(text);
    });

    it("empties the pane on データベースを閉じる when it showed a table of the database, and leaves a pane that shows another database", async () => {
      await openShop();
      await mock("database_records", databaseRecords(["id"], [[databaseCell("1", "number")]]));
      await row("p1/d/shop/t/users").click();
      await waitForCalls("database_records");
      await pickDb("p1/d/information_schema", 2);
      await expect($("#database-work h3")).toHaveText("shop.users");
      await pickDb("p1/d/shop", 2);
      expect(await count("#database-work > *")).toBe(0);
      await expect(row("p1")).toHaveAttribute("aria-pressed", "true");
    });
  });


  it("has 切断 in the menu of an open connection only, between 編集 and 削除", async () => {
    await openTree();
    await rightPress("p1");
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["接続情報", "編集", "切断", "削除"]);
    await browser.keys("Escape");
    await rightPress("p2");
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["接続情報", "編集", "削除"]);
    await browser.keys("Escape");
  });

  it("disconnects from the menu: database_disconnect with the id, the tree closes, the dot goes gray and the work pane empties", async () => {
    await openTree();
    await row("p1/d/shop").click();
    await waitForCount("#database-work tbody tr", 3);
    const closed = await mock("database_disconnect", null);
    await pickFromMenu("p1", "切断");
    expect(await waitForCalls(closed)).toEqual([{ id: "p1" }]);
    expect(await keys()).toEqual(["p1", "p2"]);
    await expect(row("p1")).toHaveAttribute("aria-expanded", "false");
    await expect(row("p1")).toHaveAttribute("aria-pressed", "true");
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
    expect(await count("#database-work > *")).toBe(0);
    await expect($("#database-work-tabs")).not.toBeDisplayed();
    await row("p1").click();
    await waitForCalls("database_connect", 2);
  });

  it("has 切断 in the menu of a connection that is opening, and disconnects it: database_disconnect with the id, the dot goes gray and the output line goes", async () => {
    await openDatabase();
    const connect = await mock("database_connect", holds);
    await row("p1").click();
    await waitForCalls(connect);
    await emitEvent("database-script-output", { id: "p1", line: "Starting session" });
    await browser.waitUntil(async () => (await notes())[0] === "Starting session");
    await expect(dot("p1")).toHaveAttribute("data-state", "connecting");
    await rightPress("p1");
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["接続情報", "編集", "切断", "削除"]);
    await browser.keys("Escape");
    const closed = await mock("database_disconnect", null);
    await pickFromMenu("p1", "切断");
    expect(await waitForCalls(closed)).toEqual([{ id: "p1" }]);
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
    await expect(row("p1")).toHaveAttribute("aria-expanded", "false");
    expect(await notes()).toEqual([]);
    expect(await keys()).toEqual(["p1", "p2"]);
    await emitEvent("database-script-output", { id: "p1", line: "late" });
    await browser.pause(200);
    expect(await notes()).toEqual([]);
  });

  it("draws nothing of the database_connect that answers after the disconnect of a connection that was opening, and opens it again on the next press", async () => {
    await openDatabase();
    const connect = await mock("database_connect", holds);
    await row("p1").click();
    await waitForCalls(connect);
    const closed = await mock("database_disconnect", null);
    await pickFromMenu("p1", "切断");
    await waitForCalls(closed);
    await release("database_connect", ["information_schema", "shop"]);
    await browser.pause(300);
    expect(await keys()).toEqual(["p1", "p2"]);
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
    expect(await notes()).toEqual([]);
    await row("p1").click();
    await waitForCalls(connect, 2);
    await pickFromMenu("p1", "切断");
    await waitForCalls(closed, 2);
    await release("database_connect", rejects("接続を切断しました"));
    await browser.pause(300);
    expect(await notes()).toEqual([]);
    expect(await count(CARDS)).toBe(0);
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
    await mock("database_connect", ["shop"]);
    await row("p1").click();
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
    await expect(dot("p1")).toHaveAttribute("data-state", "connected");
  });

  it("closes the tree on a disconnect that fails and shows its error", async () => {
    await openTree();
    const closed = await mock("database_disconnect", rejects("接続を閉じられませんでした"));
    await pickFromMenu("p1", "切断");
    await waitForCalls(closed);
    await expect($(CARD)).toHaveText("接続を閉じられませんでした");
    expect(await keys()).toEqual(["p1", "p2"]);
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
  });

  it("closes the tree of an edited connection that Rust closed", async () => {
    await openTree();
    await mock("database_profile_save", databaseProfile("p1", "Example direct"));
    await mock("database_connections", []);
    await pickFromMenu("p1", "編集");
    await $("#database-form button[type=submit]").click();
    await waitForCalls("database_connections");
    await waitForCount('#database-side-feed [data-key^="p1/d/"]', 0);
    await expect(dot("p1")).toHaveAttribute("data-state", "closed");
    await expect($("#database-form")).not.toExist();
  });

  it("closes the tree of a connection that is deleted", async () => {
    await openTree();
    await mocks({ database_profile_delete: null, database_connections: [], database_profiles: [tunnel] });
    await pickFromMenu("p1", "削除");
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    await waitForCount("#database-side-feed .database-item", 1);
    expect(await keys()).toEqual(["p2"]);
    expect(await count("#database-work > *")).toBe(0);
  });

  it("closes the connection that was deleted while it opened, once it is open", async () => {
    await openDatabase();
    const connect = await mock("database_connect", holds);
    await mock("database_profile_delete", null);
    await row("p1").click();
    await waitForCalls(connect);
    await mock("database_profiles", [tunnel]);
    await pickFromMenu("p1", "削除");
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    await waitForCount("#database-side-feed .database-item", 1);
    const closed = await mock("database_disconnect", null);
    await release("database_connect", ["shop"]);
    expect(await waitForCalls(closed)).toEqual([{ id: "p1" }]);
    expect(await keys()).toEqual(["p2"]);
  });
});

describe("database: terminal pane", () => {
  const toggle = () => $("#database-terminal-toggle");
  const share = (id: string) => browser.execute((i) => document.getElementById(i)!.getBoundingClientRect().width / document.getElementById("database")!.getBoundingClientRect().width, id);
  const press = (key: string) => browser.execute((k) => document.getElementById("database-terminal-split")!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })), key);
  const drag = (fraction: number) =>
    browser.execute((f) => {
      const box = document.getElementById("database")!.getBoundingClientRect();
      const at = (x: number): PointerEventInit => ({ bubbles: true, cancelable: true, pointerId: 7, button: 0, clientX: box.left + box.width * x, clientY: box.top + 80 });
      document.getElementById("database-terminal-split")!.dispatchEvent(new PointerEvent("pointerdown", at(0.6)));
      document.dispatchEvent(new PointerEvent("pointermove", at(f)));
      document.dispatchEvent(new PointerEvent("pointerup", at(f)));
    }, fraction);

  it("has an icon button with no text at the right end of the header of the work pane, and the pane and its divider closed", async () => {
    await openDatabase();
    await expect(toggle()).toHaveAttribute("aria-label", "ターミナル");
    await expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect((await toggle().getText()).trim()).toBe("");
    await expect(toggle().$("svg")).toExist();
    await expect($("#database-terminal")).not.toBeDisplayed();
    await expect($("#database-terminal-split")).not.toBeDisplayed();
    const atEnd = await browser.execute(() => {
      const header = document.getElementById("database-header")!.getBoundingClientRect();
      const button = document.getElementById("database-terminal-toggle")!.getBoundingClientRect();
      return { inside: button.top >= header.top && button.bottom <= header.bottom, gap: Math.round(header.right - button.right) };
    });
    expect(atEnd.inside).toBe(true);
    expect(atEnd.gap).toBeLessThanOrEqual(32);
  });

  it("opens the pane at the right of the work pane with the divider between them, and closes it with a second press, reading no connection", async () => {
    await openDatabase([direct, tunnel], still);
    const before = await callsOf("database_profiles");
    await toggle().click();
    await expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await expect($("#database-terminal")).toBeDisplayed();
    await expect($("#database-terminal-split")).toBeDisplayed();
    await expect($("#database-terminal")).toHaveAttribute("aria-label", "ターミナル");
    const order = await browser.execute(() => {
      const left = (id: string) => document.getElementById(id)!.getBoundingClientRect().left;
      return left("database-pane") < left("database-terminal-split") && left("database-terminal-split") < left("database-terminal");
    });
    expect(order).toBe(true);
    expect(await textsOf('#database-terminal-tabs [role="tab"]')).toEqual(["Claude"]);
    expect(await count("#database-terminal-body > *")).toBe(1);
    await toggle().click();
    await expect(toggle()).toHaveAttribute("aria-pressed", "false");
    await expect($("#database-terminal")).not.toBeDisplayed();
    await expect($("#database-terminal-split")).not.toBeDisplayed();
    expect(await callsOf("database_profiles")).toEqual(before);
  });

  it("makes the head of the pane as high as the header of the work pane", async () => {
    await openDatabase();
    await toggle().click();
    const heights = await browser.execute(() => [document.getElementById("database-header")!.getBoundingClientRect().height, document.getElementById("database-terminal-head")!.getBoundingClientRect().height]);
    expect(heights[1]).toBeCloseTo(heights[0], 0);
    await expect($("#database-terminal-head")).toHaveAttribute("data-tauri-drag-region");
  });

  it("starts the pane at 35% of the screen and keeps it between 25% and 50% with the arrow keys", async () => {
    await openDatabase();
    await toggle().click();
    const split = $("#database-terminal-split");
    await expect(split).toHaveAttribute("aria-label", "ターミナルの幅");
    await expect(split).toHaveAttribute("aria-valuemin", "25");
    await expect(split).toHaveAttribute("aria-valuemax", "50");
    await expect(split).toHaveAttribute("aria-valuenow", "35");
    expect(await share("database-terminal")).toBeCloseTo(0.35, 2);
    for (let i = 0; i < 10; i++) await press("ArrowLeft");
    await expect(split).toHaveAttribute("aria-valuenow", "50");
    expect(await share("database-terminal")).toBeCloseTo(0.5, 2);
    for (let i = 0; i < 20; i++) await press("ArrowRight");
    await expect(split).toHaveAttribute("aria-valuenow", "25");
    expect(await share("database-terminal")).toBeCloseTo(0.25, 2);
  });

  it("changes the width with a drag of the divider, held to the range, and keeps it over a close and an opening", async () => {
    await openDatabase();
    await toggle().click();
    await drag(0.6);
    expect(await share("database-terminal")).toBeCloseTo(0.4, 1);
    await drag(0.1);
    await expect($("#database-terminal-split")).toHaveAttribute("aria-valuenow", "50");
    await drag(0.9);
    await expect($("#database-terminal-split")).toHaveAttribute("aria-valuenow", "25");
    await drag(0.7);
    const kept = (await $("#database-terminal-split").getAttribute("aria-valuenow")) ?? "";
    await toggle().click();
    await toggle().click();
    await expect($("#database-terminal-split")).toHaveAttribute("aria-valuenow", kept);
    expect(await share("database-terminal")).toBeCloseTo(Number(kept) / 100, 1);
  });
});

describe("database: terminal pane, terminals", () => {
  const plus = () => $("#database-terminal-plus");
  const toggle = () => $("#database-terminal-toggle");
  const apiPath = "/work/example-api";
  const zsh = "term_example-api_zsh";
  const created: OrcaStarted = { paneKey: null, handle: zsh };
  const worktreesOf = () => [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-api", "main")];
  const listed = () => orcaOverview([], worktreesOf(), { terminals: [orcaTerminal("example-api", "zsh")] });
  const unlisted = () => orcaOverview([], worktreesOf());
  const fast = timers({ orcaMirror: 250, orcaClock: 600 });
  async function openPane(list = listed(), fixtures: Record<string, unknown> = {}) {
    await boot({ inbox: inbox(), database_profiles: [direct], orca_overview: list, ...fast, ...fixtures });
    await $("#nav-database").click();
    await expect($("#database")).toBeDisplayed();
    await toggle().click();
    await expect($("#database-terminal")).toBeDisplayed();
  }
  const pick = async (path: string) => {
    await plus().click();
    await $(`.orca-dest-pop button[data-path="${path}"]`).click();
  };
  const termTab = '#database-terminal-tabs [role="tab"]:not(#database-claude-tab)';
  const tabs = () => textsOf(termTab);
  const screenText = () => $(".database-terminal-term .xterm-rows").getText();
  const waitScreen = (text: string) => browser.waitUntil(async () => (await screenText()).includes(text), { timeoutMsg: `the terminal never showed "${text}"` });
  async function openTerminal() {
    await openPane();
    const create = await mock("orca_terminal_create", created);
    await mock("orca_terminal_read", ["$ pwd"]);
    await pick(apiPath);
    await waitScreen("$ pwd");
    return create;
  }

  it("has a plus with no text after a strip that holds the Claude tab only, and a body that holds its box only", async () => {
    await openPane();
    await expect(plus()).toHaveAttribute("aria-label", "ターミナルを開く");
    await expect(plus()).toHaveAttribute("aria-haspopup", "dialog");
    expect((await plus().getText()).trim()).toBe("");
    await expect(plus().$("svg")).toExist();
    await expect($("#database-terminal-tabs")).toHaveAttribute("role", "tablist");
    expect(await count("#database-terminal-tabs > *")).toBe(1);
    expect(await count("#database-terminal-body > *")).toBe(1);
    const order = await browser.execute(() => document.getElementById("database-terminal-tabs")!.getBoundingClientRect().left < document.getElementById("database-terminal-plus")!.getBoundingClientRect().left);
    expect(order).toBe(true);
  });

  it("opens the dialog of Orca's worktrees under the plus, and creates nothing before one is picked", async () => {
    await openPane();
    const create = await mock("orca_terminal_create", created);
    await plus().click();
    await expect($(".orca-dest-pop")).toBeDisplayed();
    expect(await textsOf(".orca-dest-pop .orca-branch-row > span:first-child")).toEqual(["example-app", "example-api"]);
    expect(await textsOf(".orca-dest-pop .orca-wt-branch")).toEqual(["feat/a", "main"]);
    await browser.keys("Escape");
    await expect($(".orca-dest-pop")).not.toExist();
    expect(await callsOf(create)).toEqual([]);
    expect(await count("#database-terminal-body > *")).toBe(1);
  });

  it("opens a plain terminal in the worktree picked, with its tab, and draws its screen by the mirror", async () => {
    const create = await openTerminal();
    expect(await callsOf(create)).toEqual([{ path: apiPath, environment: null }]);
    expect(await tabs()).toEqual(["example-api ・ main"]);
    await expect($(termTab)).toHaveAttribute("aria-selected", "true");
    await expect($("#database-claude-tab")).toHaveAttribute("aria-selected", "false");
    expect(await count("#database-terminal-body > .database-terminal-term")).toBe(1);
    expect(await count(CARDS)).toBe(0);
    expect((await callsOf("orca_terminal_read"))[0]).toEqual({ handle: zsh });
  });

  it("sends a file: link ⌘+clicked in the terminal to orca_open_url, and asks Rust for no path inside the worktree (A-8)", async () => {
    await openPane();
    const create = await mock("orca_terminal_create", created);
    const fileUri = `file://${apiPath}/tmp/page.html`;
    await mock("orca_terminal_read", ["$ open", `\x1b]8;;${fileUri}\x1b\\pagelink\x1b]8;;\x1b\\`]);
    await pick(apiPath);
    await waitForCalls(create);
    await waitScreen("pagelink");
    const [relative, browserOpen, open] = await mocks({ orca_link_relative: "tmp/page.html", orca_file_open_in_browser: null, orca_open_url: null });
    const at = await browser.execute((text) => {
      const walker = document.createTreeWalker(document.querySelector(".database-terminal-term .xterm-rows")!, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const found = node.textContent!.indexOf(text);
        if (found < 0) continue;
        const range = document.createRange();
        range.setStart(node, found);
        range.setEnd(node, found + text.length);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
      throw new Error(`no "${text}" on the screen`);
    }, "pagelink");
    const mouse = (type: string) =>
      browser.execute(
        (t, point) => {
          document.querySelector(".database-terminal-term .xterm-screen")!.dispatchEvent(new MouseEvent(t, { clientX: point.x, clientY: point.y, button: 0, metaKey: true, bubbles: true, cancelable: true }));
        },
        type,
        at,
      );
    await mouse("mousemove");
    await browser.pause(100);
    await mouse("mousedown");
    await mouse("mouseup");
    expect(await waitForCalls(open)).toEqual([{ url: fileUri }]);
    expect(await callsOf(relative)).toEqual([]);
    expect(await callsOf(browserOpen)).toEqual([]);
  });

  it("streams the terminal of a saved environment and draws what Orca sends", async () => {
    await openPane(placedOverview([], worktreesOf(), studio));
    await waitForCalls("orca_stream_open");
    await sendStream(placedStream([], worktreesOf(), [orcaTerminal("example-api", "zsh")]));
    const create = await mock("orca_terminal_create", created);
    const read = await mock("orca_terminal_read", ["$ mirror"]);
    await pick(apiPath);
    expect(await waitForCalls(create)).toEqual([{ path: apiPath, environment: "Studio" }]);
    const streamed = await waitForCalls("orca_stream_terminal");
    expect((streamed[0] as { handle: string }).handle).toBe(zsh);
    await sendTerm({ kind: "snapshot", data: "$ hello", cols: 80, rows: 24 });
    await waitScreen("$ hello");
    expect(await callsOf(read)).toEqual([]);
  });

  it("reads nothing while the pane is closed, and shows the terminal again when it is opened", async () => {
    await openTerminal();
    await toggle().click();
    await expect($("#database-terminal")).not.toBeDisplayed();
    const read = await mock("orca_terminal_read", ["$ again"]);
    await browser.pause(400);
    expect(await callsOf(read)).toEqual([]);
    expect(await count(".database-terminal-term")).toBe(1);
    await toggle().click();
    expect((await waitForCalls(read))[0]).toEqual({ handle: zsh });
    await waitScreen("$ again");
    expect(await tabs()).toEqual(["example-api ・ main"]);
  });

  it("reads nothing while another screen is shown, and goes on when the database screen is shown again", async () => {
    await openTerminal();
    await $("#nav-mail").click();
    await expect($("#database")).not.toBeDisplayed();
    await browser.pause(400);
    const read = await mock("orca_terminal_read", ["$ back"]);
    await browser.pause(400);
    expect(await callsOf(read)).toEqual([]);
    await $("#nav-database").click();
    expect((await waitForCalls(read))[0]).toEqual({ handle: zsh });
  });

  it("forgets the terminal, with its tab and its reads, when the list no longer holds it", async () => {
    await openTerminal();
    await mock("orca_overview", unlisted());
    await waitForCount("#database-terminal-tabs > *", 1);
    await waitForCount(".database-terminal-term", 0);
    expect(await count("#database-terminal-body > *")).toBe(1);
    await expect($("#database-claude-tab")).toHaveAttribute("aria-selected", "true");
    const read = await mock("orca_terminal_read", ["$"]);
    await browser.pause(400);
    expect(await callsOf(read)).toEqual([]);
  });

  it("shows no terminal while the list does not hold it, and forgets nothing it has not held yet", async () => {
    await openPane(unlisted());
    const read = await mock("orca_terminal_read", ["$ late"]);
    await mock("orca_terminal_create", created);
    await pick(apiPath);
    await expect($(termTab)).toExist();
    await browser.pause(400);
    expect(await callsOf(read)).toEqual([]);
    await mock("orca_overview", listed());
    expect((await waitForCalls(read))[0]).toEqual({ handle: zsh });
    await waitScreen("$ late");
  });

  it("keeps the plus off while the terminal is opened", async () => {
    await openPane();
    const create = await mock("orca_terminal_create", holds);
    await mock("orca_terminal_read", ["$ pwd"]);
    await pick(apiPath);
    await waitForCalls(create);
    await expect(plus()).toBeDisabled();
    await release(create, created);
    await expect(plus()).toBeEnabled();
    await waitScreen("$ pwd");
  });

  it("starts no reads when the pane was closed while the terminal was opened, and starts them when it is opened", async () => {
    await openPane();
    const create = await mock("orca_terminal_create", holds);
    await pick(apiPath);
    await waitForCalls(create);
    await toggle().click();
    await expect($("#database-terminal")).not.toBeDisplayed();
    // A closed pane reads nothing even with the watch running, so the watch itself is counted: the intervals set at the period of the mirror.
    await browser.execute(() => {
      const w = window as unknown as { __watches: number };
      const set = window.setInterval.bind(window);
      w.__watches = 0;
      window.setInterval = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => {
        if (ms === 250) w.__watches++;
        return set(handler, ms, ...args);
      }) as typeof window.setInterval;
    });
    const watches = () => browser.execute(() => (window as unknown as { __watches: number }).__watches);
    await release(create, created);
    await waitForCount(termTab, 1);
    const overview = await mock("orca_overview", listed());
    const read = await mock("orca_terminal_read", ["$ pwd"]);
    await browser.pause(600);
    expect(await watches()).toBe(0);
    expect(await callsOf(overview)).toEqual([]);
    expect(await callsOf(read)).toEqual([]);
    await toggle().click();
    expect(await watches()).toBeGreaterThan(0);
    await waitForCalls(overview);
    expect((await waitForCalls(read))[0]).toEqual({ handle: zsh });
    await waitScreen("$ pwd");
  });

  const app = "term_example-app_zsh";
  const appPath = "/work/example-app";
  const bothListed = () => orcaOverview([], worktreesOf(), { terminals: [orcaTerminal("example-api", "zsh"), orcaTerminal("example-app", "zsh")] });
  const tabButton = (n: number) => $(`#database-terminal-tabs [role="presentation"]:nth-child(${n + 1}) [role="tab"]`);
  const closeButton = (n: number) => $(`#database-terminal-tabs [role="presentation"]:nth-child(${n + 1}) .icon-btn`);
  const selection = () => browser.execute(() => [...document.querySelectorAll('#database-terminal-tabs [role="tab"]:not(#database-claude-tab)')].map((e) => e.getAttribute("aria-selected")));
  const readHandles = async () => [...new Set(((await callsOf("orca_terminal_read")) as { handle: string }[]).map((c) => c.handle))];
  async function openTwo(list = bothListed()) {
    await openPane(list);
    await mock("orca_terminal_create", created);
    await mock("orca_terminal_read", ["$ pwd"]);
    await pick(apiPath);
    await waitScreen("$ pwd");
    await mock("orca_terminal_create", { paneKey: null, handle: app });
    await pick(appPath);
    await waitForCount(termTab, 2);
  }

  it("gives a second terminal a second tab that is selected, and keeps the first", async () => {
    await openTwo();
    expect(await tabs()).toEqual(["example-api ・ main", "example-app ・ feat/a"]);
    expect(await selection()).toEqual(["false", "true"]);
    expect(await count(".database-terminal-term")).toBe(1);
    await browser.waitUntil(async () => ((await callsOf("orca_terminal_read")) as { handle: string }[]).at(-1)?.handle === app, { timeoutMsg: "the second terminal was never read" });
  });

  it("switches to the terminal of the tab pressed, and reads only the one shown", async () => {
    await openTwo();
    await tabButton(1).click();
    expect(await selection()).toEqual(["true", "false"]);
    await browser.pause(500);
    const read = await mock("orca_terminal_read", ["$ pwd"]);
    await browser.pause(600);
    expect(await readHandles()).toEqual([zsh]);
    await tabButton(2).click();
    expect(await selection()).toEqual(["false", "true"]);
    await browser.pause(500);
    await mock(read, ["$ pwd"]);
    await browser.pause(600);
    expect(await readHandles()).toEqual([app]);
    expect(await count(".database-terminal-term")).toBe(1);
  });

  it("streams only the terminal of the tab selected, and ends the stream of the one left", async () => {
    await openPane(placedOverview([], worktreesOf(), studio));
    await waitForCalls("orca_stream_open");
    await sendStream(placedStream([], worktreesOf(), [orcaTerminal("example-api", "zsh"), orcaTerminal("example-app", "zsh")]));
    await mock("orca_terminal_create", created);
    await pick(apiPath);
    expect(((await waitForCalls("orca_stream_terminal"))[0] as { handle: string }).handle).toBe(zsh);
    const closed = await mock("orca_stream_terminal_close", null);
    await mock("orca_terminal_create", { paneKey: null, handle: app });
    await pick(appPath);
    expect(((await waitForCalls("orca_stream_terminal", 2))[1] as { handle: string }).handle).toBe(app);
    expect(((await waitForCalls(closed))[0] as { handle: string }).handle).toBe(zsh);
    await tabButton(1).click();
    expect(((await waitForCalls("orca_stream_terminal", 3))[2] as { handle: string }).handle).toBe(zsh);
    expect(((await waitForCalls(closed, 2))[1] as { handle: string }).handle).toBe(app);
  });

  it("does not show a terminal of the tab that the list does not hold yet", async () => {
    await openPane(listed());
    await mock("orca_terminal_create", created);
    await mock("orca_terminal_read", ["$ pwd"]);
    await pick(apiPath);
    await waitScreen("$ pwd");
    await mock("orca_terminal_create", { paneKey: null, handle: app });
    await pick(appPath);
    await waitForCount(termTab, 2);
    await browser.pause(400);
    const read = await mock("orca_terminal_read", ["$ pwd"]);
    await browser.pause(600);
    expect(await callsOf(read)).toEqual([]);
    expect(await selection()).toEqual(["false", "true"]);
  });

  it("has a close button beside each tab, with a drawn cross and no text", async () => {
    await openTwo();
    const labels = ["example-api ・ mainを閉じる", "example-app ・ feat/aを閉じる"];
    for (const [i, n] of ([1, 2] as const).entries()) {
      await expect(closeButton(n)).toHaveAttribute("aria-label", labels[i]);
      expect((await closeButton(n).getText()).trim()).toBe("");
      await expect(closeButton(n).$("svg")).toExist();
      await expect(closeButton(n)).toBeEnabled();
    }
    expect(await count('#database-terminal-tabs [role="tab"] .icon-btn')).toBe(0);
  });

  it("closes the terminal in Orca with its handle and place, and drops its tab without selecting it", async () => {
    await openTwo();
    const close = await mock("orca_close", null);
    await closeButton(1).click();
    expect(await waitForCalls(close)).toEqual([{ handle: zsh, environment: null }]);
    await waitForCount(termTab, 1);
    expect(await tabs()).toEqual(["example-app ・ feat/a"]);
    expect(await selection()).toEqual(["true"]);
    await mock("orca_terminal_read", ["$ pwd"]);
    await browser.pause(600);
    expect(await readHandles()).toEqual([app]);
  });

  it("selects the tab before the one closed when the last tab is closed, and selects the Claude tab when no terminal is left", async () => {
    await openTwo();
    const close = await mock("orca_close", null);
    await closeButton(2).click();
    await waitForCount(termTab, 1);
    expect(await tabs()).toEqual(["example-api ・ main"]);
    expect(await selection()).toEqual(["true"]);
    await browser.waitUntil(async () => ((await callsOf("orca_terminal_read")) as { handle: string }[]).at(-1)?.handle === zsh, { timeoutMsg: "the first terminal was not shown again" });
    await closeButton(1).click();
    expect((await waitForCalls(close, 2)).map((c) => (c as { handle: string }).handle)).toEqual([app, zsh]);
    await waitForCount("#database-terminal-tabs > *", 1);
    await waitForCount(".database-terminal-term", 0);
    expect(await count("#database-terminal-body > *")).toBe(1);
    await expect($("#database-claude-tab")).toHaveAttribute("aria-selected", "true");
    await expect($("#database-claude-term")).toBeDisplayed();
    const read = await mock("orca_terminal_read", ["$"]);
    await browser.pause(600);
    expect(await callsOf(read)).toEqual([]);
  });

  it("selects the tab that followed the one closed", async () => {
    await openTwo();
    await tabButton(1).click();
    await mock("orca_close", null);
    await closeButton(1).click();
    await waitForCount(termTab, 1);
    expect(await tabs()).toEqual(["example-app ・ feat/a"]);
    expect(await selection()).toEqual(["true"]);
  });

  it("closes a terminal of a saved environment with the name of the environment", async () => {
    await openPane(placedOverview([], worktreesOf(), studio));
    await waitForCalls("orca_stream_open");
    await sendStream(placedStream([], worktreesOf(), [orcaTerminal("example-api", "zsh")]));
    await mock("orca_terminal_create", created);
    await pick(apiPath);
    await waitForCalls("orca_stream_terminal");
    const close = await mock("orca_close", null);
    await closeButton(1).click();
    expect(await waitForCalls(close)).toEqual([{ handle: zsh, environment: "Studio" }]);
    await waitForCount("#database-terminal-tabs > *", 1);
  });

  it("keeps the close button off while the close is on its way, and drops the tab when Orca has closed it", async () => {
    await openTwo();
    const close = await mock("orca_close", holds);
    await closeButton(1).click();
    await waitForCalls(close);
    await expect(closeButton(1)).toBeDisabled();
    await expect(closeButton(2)).toBeEnabled();
    expect(await count(termTab)).toBe(2);
    await release(close, null);
    await waitForCount(termTab, 1);
  });

  it("keeps the tab and says Rust's message on a card when the close fails, and reads the list again", async () => {
    await openTwo();
    const close = await mock("orca_close", rejects("Orca が時間内に応答しませんでした"));
    const overview = await mock("orca_overview", bothListed());
    await closeButton(1).click();
    await waitForCalls(close);
    await waitForCard("Orca が時間内に応答しませんでした");
    await waitForCalls(overview);
    expect(await tabs()).toEqual(["example-api ・ main", "example-app ・ feat/a"]);
    await expect(closeButton(1)).toBeEnabled();
    await mock("orca_close", null);
    await closeButton(1).click();
    await waitForCount(termTab, 1);
  });

  it("forgets a terminal that Orca closed, whether or not its tab is selected, and keeps the other with its reads", async () => {
    await openTwo();
    await mock("orca_overview", orcaOverview([], worktreesOf(), { terminals: [orcaTerminal("example-app", "zsh")] }));
    await waitForCount(termTab, 1);
    expect(await tabs()).toEqual(["example-app ・ feat/a"]);
    expect(await selection()).toEqual(["true"]);
    const read = await mock("orca_terminal_read", ["$ pwd"]);
    expect(((await waitForCalls(read))[0] as { handle: string }).handle).toBe(app);
    expect(await count(".database-terminal-term")).toBe(1);
  });

  it("shows the Claude tab first, selects the terminal that is opened, and shows the Claude box again when its tab is pressed", async () => {
    await openTerminal();
    expect(await textsOf('#database-terminal-tabs [role="tab"]')).toEqual(["Claude", "example-api ・ main"]);
    await expect($("#database-claude-term")).not.toBeDisplayed();
    await expect($(".database-terminal-term")).toBeDisplayed();
    await $("#database-claude-tab").click();
    await expect($("#database-claude-tab")).toHaveAttribute("aria-selected", "true");
    expect(await selection()).toEqual(["false"]);
    await expect($("#database-claude-term")).toBeDisplayed();
    await expect($(".database-terminal-term")).not.toBeDisplayed();
    expect((await callsOf("claude_code_start")).length).toBe(1);
    await tabButton(1).click();
    expect(await selection()).toEqual(["true"]);
    await expect($("#database-claude-term")).not.toBeDisplayed();
  });

  it("drops the Claude tab with its close button and keeps the pane and the terminal, which is selected", async () => {
    await openTerminal();
    await $("#database-claude-tab").click();
    const close = await mock("claude_code_close", null);
    await closeButton(0).click();
    expect(await waitForCalls(close)).toEqual([{ id: "database-claude", launch: 1 }]);
    await expect($("#database-claude-tab")).not.toExist();
    await expect($("#database-terminal")).toBeDisplayed();
    await expect(toggle()).toHaveAttribute("aria-pressed", "true");
    expect(await tabs()).toEqual(["example-api ・ main"]);
    expect(await selection()).toEqual(["true"]);
    await mock("orca_terminal_read", ["$ pwd"]);
    await waitScreen("$ pwd");
  });

  it("drops the Claude tab when its process ends, keeps the pane while a terminal is open, and starts Claude Code again when the pane is opened after the terminals are gone", async () => {
    await openTerminal();
    await sendClaudeCode({ kind: "ended", message: "Claude Code が終わりました", clean: true });
    await expect($("#database-claude-tab")).not.toExist();
    await expect($("#database-terminal")).toBeDisplayed();
    expect(await tabs()).toEqual(["example-api ・ main"]);
    await toggle().click();
    await toggle().click();
    expect((await waitForCalls("claude_code_start", 2)).length).toBe(2);
    await expect($("#database-claude-tab")).toBeDisplayed();
  });

  it("keeps the process of Claude Code when the pane is closed and when another screen is shown", async () => {
    await openPane();
    await waitForCalls("claude_code_start");
    const close = await mock("claude_code_close", null);
    await toggle().click();
    await expect($("#database-terminal")).not.toBeDisplayed();
    await toggle().click();
    await $("#nav-mail").click();
    await browser.pause(400);
    await $("#nav-database").click();
    await expect($("#database-claude-tab")).toBeDisplayed();
    await expect($("#database-claude-term")).toBeDisplayed();
    expect(await callsOf(close)).toEqual([]);
    expect((await callsOf("claude_code_start")).length).toBe(1);
  });

  it("says on a card that Orca is missing, and opens no dialog", async () => {
    await openPane(orcaOverview([], [], { state: "missing" }));
    const create = await mock("orca_terminal_create", created);
    await plus().click();
    await waitForCard("orca コマンドが見つかりません");
    await expect($(".orca-dest-pop")).not.toExist();
    expect(await callsOf(create)).toEqual([]);
  });

  it("says on a card that the list could not be read, and opens the dialog at the next press", async () => {
    await openPane(orcaOverview([], [], { state: "failed", message: "接続できません" }));
    await plus().click();
    await waitForCard("読み込めませんでした: 接続できません");
    expect(await count(CARDS)).toBe(1);
    await mock("orca_overview", listed());
    await plus().click();
    await expect($(".orca-dest-pop")).toBeDisplayed();
  });

  it("says Rust's message on a card when the terminal cannot be opened, and keeps the one that is held", async () => {
    await openTerminal();
    await mock("orca_terminal_create", rejects("起動先の worktree が見つかりません。一覧を読み直してください"));
    await pick("/work/example-app");
    await waitForCard("起動先の worktree が見つかりません。一覧を読み直してください");
    expect(await tabs()).toEqual(["example-api ・ main"]);
    await expect(plus()).toBeEnabled();
    await mock("orca_terminal_create", { paneKey: null, handle: null });
    await pick("/work/example-app");
    await waitForCard("Orca がターミナルの名前を返しませんでした");
    expect(await tabs()).toEqual(["example-api ・ main"]);
  });
});
