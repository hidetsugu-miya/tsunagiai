// A part registered with `whileOn` starts only once the list has been read, so an off screen never starts. The inbox cannot be turned off, so no part of it is registered here (A-5, A-50, #680).
import type { MenuEntry } from "./bindings/MenuEntry";
import type { MenuScreen } from "./bindings/MenuScreen";

const SCREENS: MenuScreen[] = ["orca", "mail", "calendar", "todo", "slack", "database", "jira"];

let on = new Set<MenuScreen>(SCREENS);
let read = false;

interface Part {
  screen: MenuScreen;
  start: () => void;
  stop: () => void;
  // null until the saved list is read, so the first read starts or stops each part, whichever the screen is.
  running: boolean | null;
}
const parts: Part[] = [];

export const screenOn = (screen: MenuScreen) => on.has(screen);

function settle(part: Part) {
  if (!read) return;
  const want = on.has(part.screen);
  if (want === part.running) return;
  part.running = want;
  if (want) part.start();
  else part.stop();
}

export function whileOn(screen: MenuScreen, start: () => void, stop: () => void) {
  const part: Part = { screen, start, stop, running: null };
  parts.push(part);
  settle(part);
}

export function everyWhileOn(screen: MenuScreen, run: () => void, ms: number) {
  let timer: number | null = null;
  whileOn(
    screen,
    () => {
      timer = window.setInterval(run, ms);
    },
    () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    },
  );
}

export function applyMenu(items: MenuEntry[]) {
  on = new Set(items.filter((entry) => entry.enabled).map((entry) => entry.screen));
  on.add("mail");
  read = true;
  for (const part of parts) settle(part);
}

export const everyScreenOn = (): MenuEntry[] => SCREENS.map((screen) => ({ screen, enabled: true }));
