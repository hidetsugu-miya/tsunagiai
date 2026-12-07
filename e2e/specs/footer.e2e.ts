import type { MachineResources } from "../../ts/bindings/MachineResources";
import { boot, callsOf, claudeReady, holds, inbox, mock, release, slackLoad, slackTs, textsOf, timeline, timelineMessage, timers, waitForCalls, waitForText, weekOfToday } from "../support";

const heap = (unread: number) => Array.from({ length: unread }, (_, i) => timelineMessage(slackTs(i + 1, i), `Person ${i}`, "dev", `unread ${i}`, { unread: true, channel: `C${i}` }));

describe("orca footer: the resources (A-48, #1811, #2117)", () => {
  const machine = (name: string, extra: Partial<MachineResources> = {}): MachineResources => ({ environment: null, name, cpuPercent: 38, loadAverage: 4.52, cores: 12, memoryPercent: 10, usedBytes: 6871947674, totalBytes: 68719476736, error: null, ...extra });
  const saved = (name: string, extra: Partial<MachineResources> = {}) => machine(name, { environment: name, cpuPercent: 9, loadAverage: 1.56, cores: 18, memoryPercent: 11, ...extra });
  const silent = { cpuPercent: null, loadAverage: null, cores: null, memoryPercent: null, usedBytes: null, totalBytes: null, error: "unavailable" };
  const start = async (fixtures: Record<string, unknown> = {}) => {
    await boot({ inbox: inbox(), slack_load: slackLoad, slack_timeline: timeline(heap(3), { refreshSecs: 1 }), claude_status: claudeReady, calendar_week: weekOfToday(), ...fixtures });
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
  };
  // The reading never comes by itself in a spec that does not shorten it: only the start and the opening of the pane read.
  const quiet = timers({ machineResources: 600_000 });
  const stats = () => textsOf("#orca-resources .stat");
  const names = () => textsOf("#orca-resources .res-name");
  const expanded = () => browser.execute(() => [...document.querySelectorAll("#orca-resources button.res-row")].map((b) => b.getAttribute("aria-expanded")));
  const pane = () =>
    browser.execute(() =>
      [...document.querySelectorAll("#resource-pane-list .res-machine")].map((section) =>
        [...section.querySelectorAll("h3, .res-row")].map((n) => (n.matches(".res-row") ? [...n.children].map((c) => c.textContent).join(" ") : (n.textContent ?? ""))),
      ),
    );
  const open = async () => {
    await $$("#orca-resources button.res-row")[0].click();
    await expect($("#resource-pane")).toBeDisplayed();
  };

  it("shows the CPU and memory of each machine on one line in #orca-footer > #orca-resources, under the list and the work pane, with no heading, with icons and a dash where there is none", async () => {
    await start({ machine_resources: [machine("my-mac"), saved("PC 1", { memoryPercent: null })], ...quiet });
    await waitForText("#orca-resources", "PC 1");
    await expect($("#footer")).not.toExist();
    await expect($("#unread-pane")).not.toExist();
    await expect($("#orca-footer > #orca-resources")).toExist();
    await expect($("#orca-dock #orca-resources")).not.toExist();
    await expect($("#orca-footer")).toBeDisplayed();
    await expect($("#orca-resources")).toBeDisplayed();
    await expect($("#orca-dock")).not.toBeDisplayed();
    expect(await names()).toEqual(["my-mac", "PC 1"]);
    expect(await stats()).toEqual(["CPU 38%", "メモリ 10%", "CPU 9%", "メモリ —"]);
    const shape = await browser.execute(() => {
      const box = document.getElementById("orca-resources")!;
      const rows = [...box.querySelectorAll("button.res-row")];
      return {
        children: [...box.children].map((c) => c.tagName),
        headings: box.querySelectorAll("h2, h3, .orca-dock-head").length,
        rowIcons: rows.map((r) => r.querySelector(".res-icon svg path")?.getAttribute("d") ?? null),
        rowParts: rows.map((r) => [...r.children].map((c) => c.className)),
        tops: rows.map((r) => Math.round(r.getBoundingClientRect().top)),
      };
    });
    expect(shape.children).toEqual(["BUTTON", "BUTTON"]);
    expect(shape.headings).toBe(0);
    expect(shape.rowIcons).toEqual(["M8 20h8M12 16v4", "M7 7h.01M7 17h.01"]);
    expect(shape.rowParts).toEqual([
      ["res-icon", "res-name", "stat", "stat"],
      ["res-icon", "res-name", "stat", "stat"],
    ]);
    expect(new Set(shape.tops).size).toBe(1);
    const place = await browser.execute(() => {
      const r = (id: string) => document.getElementById(id)!.getBoundingClientRect();
      const [content, screen, footer, list, session, right, ver, settings] = ["content", "orca", "orca-footer", "orca-list", "orca-session", "footer-right", "app-version", "nav-settings"].map(r);
      return {
        width: Math.round(footer.width) === Math.round(content.width),
        bottom: Math.round(footer.bottom) === Math.round(innerHeight),
        underScreen: screen.bottom <= footer.top + 1,
        underList: list.bottom <= footer.top + 1,
        underSession: session.bottom <= footer.top + 1,
        rightAtEnd: Math.round(footer.right - right.right) <= 12,
        verBeforeSettings: ver.right <= settings.left,
      };
    });
    expect(place).toEqual({ width: true, bottom: true, underScreen: true, underList: true, underSession: true, rightAtEnd: true, verBeforeSettings: true });
  });

  it("draws a dash for a machine that gave nothing, and draws 80% and over in orange", async () => {
    await start({ machine_resources: [machine("my-mac", { cpuPercent: 80, memoryPercent: 79 }), saved("PC 1", silent)], ...quiet });
    await waitForText("#orca-resources", "PC 1");
    expect(await stats()).toEqual(["CPU 80%", "メモリ 79%", "CPU —", "メモリ —"]);
    const colors = await browser.execute(() => [...document.querySelectorAll("#orca-resources .stat-num")].map((n) => getComputedStyle(n).color));
    const [hot, plain] = [colors[0], colors[1]];
    expect(hot).toBe("rgb(154, 91, 0)");
    expect(plain).not.toBe(hot);
    expect(colors.map((c) => c === hot)).toEqual([true, false, false, false]);
  });

  it("keeps #orca-footer visible with #app-version and #nav-settings at the right end while hiding #orca-resources when there is no machine, and hides #orca-dock when AI usage is empty", async () => {
    await start({ machine_resources: [], ...quiet });
    await waitForCalls("machine_resources");
    await expect($("#orca-resources")).not.toBeDisplayed();
    await expect($("#orca-footer")).toBeDisplayed();
    await expect($("#footer-right #app-version")).toBeDisplayed();
    await expect($("#footer-right #nav-settings")).toBeDisplayed();
    await expect($("#orca-dock")).not.toBeDisplayed();
  });

  it("hides #orca-resources while keeping #orca-footer visible when the last reading has no machine any more", async () => {
    await start({ machine_resources: [machine("my-mac")], ...timers({ machineResources: 300 }) });
    await waitForText("#orca-resources", "CPU 38%");
    await expect($("#orca-footer")).toBeDisplayed();
    await mock("machine_resources", []);
    await browser.waitUntil(async () => !(await $("#orca-resources").isDisplayed()));
    await expect($("#orca-footer")).toBeDisplayed();
    await expect($("#footer-right #app-version")).toBeDisplayed();
    await expect($("#footer-right #nav-settings")).toBeDisplayed();
  });

  it("draws a name that comes from outside as text", async () => {
    await start({ machine_resources: [machine("<i>PC</i>")], ...quiet });
    await waitForText("#orca-resources", "CPU 38%");
    expect(await names()).toEqual(["<i>PC</i>"]);
    expect(await browser.execute(() => document.querySelectorAll("#orca-resources i").length)).toBe(0);
  });

  it("opens the pane from the right, down to the bottom of the window, with the heading リソース and the CPU and memory of each machine under it", async () => {
    await start({ machine_resources: [machine("my-mac"), saved("PC 1", { cpuPercent: 85 })], ...quiet });
    await waitForText("#orca-resources", "PC 1");
    await expect($("#resource-pane")).not.toBeDisplayed();
    await open();
    await expect($("#resource-pane h2")).toHaveText("リソース");
    expect(await expanded()).toEqual(["true", "true"]);
    const place = await browser.execute(() => {
      const p = document.getElementById("resource-pane")!.getBoundingClientRect();
      return { width: Math.round(p.width), right: Math.round(innerWidth - p.right), bottom: Math.round(innerHeight - p.bottom) };
    });
    expect(place).toEqual({ width: 380, right: 0, bottom: 0 });
    expect(await pane()).toEqual([
      ["my-mac", "CPU 38% 4.52 / 12 コア", "メモリ 10% 6.4 / 64 GB"],
      ["PC 1", "CPU 85% 1.56 / 18 コア", "メモリ 11% 6.4 / 64 GB"],
    ]);
    const hot = await browser.execute(() => [...document.querySelectorAll("#resource-pane-list .stat-num")].filter((n) => n.classList.contains("hot")).map((n) => n.textContent));
    expect(hot).toEqual(["85%"]);
    expect(await browser.execute(() => document.querySelectorAll("#resource-pane-list .res-group, #resource-pane-list svg").length)).toBe(0);
  });

  it("draws a machine that gave nothing in the pane as dashes with no small text", async () => {
    await start({ machine_resources: [machine("my-mac", silent)], ...quiet });
    await waitForText("#orca-resources", "CPU —");
    await open();
    expect(await pane()).toEqual([
      ["my-mac", "CPU —", "メモリ —"],
    ]);
  });

  it("closes the pane with the close button, with a row of #orca-resources and with a press outside it", async () => {
    await start(quiet);
    await waitForText("#orca-resources", "CPU 38%");
    await open();
    await $("#resource-pane-close").click();
    await expect($("#resource-pane")).not.toBeDisplayed();
    expect(await expanded()).toEqual(["false"]);
    await open();
    await $$("#orca-resources button.res-row")[0].click();
    await expect($("#resource-pane")).not.toBeDisplayed();
    await open();
    await $("#orca-work").click({ x: 0 });
    await expect($("#resource-pane")).not.toBeDisplayed();
  });

  it("reads the load when the pane is opened, reads again by the period only", async () => {
    await start(quiet);
    await waitForText("#orca-resources", "CPU 38%");
    const resources = await mock("machine_resources", [machine("my-mac", { cpuPercent: 51 })]);
    await browser.pause(300);
    expect(await callsOf(resources)).toEqual([]);
    await open();
    await waitForCalls(resources);
    expect(await callsOf(resources)).toHaveLength(1);
    await waitForText("#resource-pane-list", "51%");
  });

  it("reads the load every period, one reading at a time", async () => {
    await start(timers({ machineResources: 100 }));
    await waitForText("#orca-resources", "CPU 38%");
    const resources = await mock("machine_resources", holds);
    await waitForCalls(resources);
    await browser.pause(300);
    expect(await callsOf(resources)).toHaveLength(1);
    await release(resources, [machine("my-mac", { cpuPercent: 44 })]);
    await waitForText("#orca-resources", "CPU 44%");
    await waitForCalls(resources, 2);
  });

  it("reads nothing while the window is hidden, and reads again when it is shown", async () => {
    await start(timers({ machineResources: 100 }));
    await waitForText("#orca-resources", "CPU 38%");
    await browser.execute(() => Object.defineProperty(document, "hidden", { get: () => true, configurable: true }));
    const resources = await mock("machine_resources", [machine("my-mac")]);
    await browser.pause(350);
    expect(await callsOf(resources)).toEqual([]);
    await browser.execute(() => Object.defineProperty(document, "hidden", { get: () => false, configurable: true }));
    await waitForCalls(resources);
  });

  it("draws the machines of the last reading only: a saved environment that left the list goes from #orca-resources and from the open pane", async () => {
    await start({ machine_resources: [machine("my-mac"), saved("PC 1")], ...timers({ machineResources: 300 }) });
    await waitForText("#orca-resources", "PC 1");
    await open();
    expect((await pane()).map((s) => s[0])).toEqual(["my-mac", "PC 1"]);
    await mock("machine_resources", [machine("my-mac")]);
    await browser.waitUntil(async () => (await names()).length === 1);
    expect(await names()).toEqual(["my-mac"]);
    expect(await expanded()).toEqual(["true"]);
    expect((await pane()).map((s) => s[0])).toEqual(["my-mac"]);
  });
});
