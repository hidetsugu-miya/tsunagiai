// A newer version is replaced in the background in auto mode; the popup then asks for a restart, never restarts by itself, so no screen in use is lost.
import type { AppInfo } from "./bindings/AppInfo";
import type { UpdateInfo } from "./bindings/UpdateInfo";
import type { UpdateMode } from "./bindings/UpdateMode";
import { $, composing } from "./dom.js";
import { invoke } from "./ipc.js";
import { logError, showFailure } from "./error-card.js";

const CHECK_EVERY_MS = 5 * 60 * 1000;

let info: AppInfo | null = null;
let mode: UpdateMode = "auto";
let update: UpdateInfo | null = null;
let checking = false;
let failed = false;
// When the last check started; a window shown again checks when it is older than CHECK_EVERY_MS.
let lastCheck = 0;
// The version whose background replacement failed: it is not downloaded again every few minutes; the popup still offers it.
let autoFailed: string | null = null;
let dismissed: string | null = null;
let applying = false;
// The version menu was opened by a press of the version. It is never open together with the notice of a new version: opening it counts as あとで for the version that the notice shows.
let clicked = false;

function status(): [string, string] {
  if (!info?.updatable) return ["off", "対応していません"];
  if (checking) return ["off", "確認中"];
  if (failed) return ["off", "確認できません"];
  if (!update) return ["ok", "最新"];
  return ["warn", update.installed ? "再起動待ち" : "更新あり"];
}

const noticeShown = () => !clicked && update !== null && update.version !== dismissed;

// The toast stacks above the open one (--toast-bottom); neither takes focus.
function render() {
  if (!info) return;
  const menuOpen = clicked;
  const noticeOpen = noticeShown();
  const [kind, label] = status();
  const pending = update !== null;
  const ver = $("app-version");
  ver.querySelector<HTMLElement>(".ver-text")!.textContent = update ? `v${info.version} → v${update.version}` : `v${info.version}`;
  ver.querySelector<HTMLElement>(".ver-dot")!.hidden = !pending;
  ver.classList.toggle("has-update", pending);
  if (update) ver.setAttribute("aria-label", `v${info.version}（v${update.version} があります）`);
  else ver.removeAttribute("aria-label");
  ver.setAttribute("aria-expanded", String(menuOpen));
  if (update) {
    $("update-pop-title").textContent = update.installed ? `v${update.version} の準備ができました` : `v${update.version} があります`;
    $("update-pop-text").textContent = update.installed ? "再起動すると反映されます" : "入れ替えて再起動します";
    $<HTMLButtonElement>("update-go").textContent = update.installed ? "再起動" : "更新して再起動";
    $<HTMLButtonElement>("version-go").textContent = update.installed ? `v${update.version} に再起動` : `v${update.version} に更新して再起動`;
  }
  for (const id of ["update-go", "version-go"]) $<HTMLButtonElement>(id).disabled = applying;
  $("version-menu-title").textContent = `v${info.version}`;
  const state = $("update-status");
  state.className = `status ${kind}`;
  state.textContent = label;
  $("update-mode").hidden = !info.updatable;
  $("update-mode-manual").setAttribute("aria-pressed", String(mode === "manual"));
  $("update-mode-auto").setAttribute("aria-pressed", String(mode === "auto"));
  $("version-menu-actions").hidden = !update;
  $<HTMLButtonElement>("update-recheck").disabled = checking || !info.updatable;
  const notice = $("update-pop");
  const menu = $("version-menu");
  notice.hidden = !noticeOpen;
  menu.hidden = !menuOpen;
  const shown = noticeOpen ? notice : menuOpen ? menu : null;
  const root = document.documentElement.style;
  if (shown) root.setProperty("--toast-bottom", `${48 + shown.offsetHeight + 8}px`);
  else root.removeProperty("--toast-bottom");
}

async function check() {
  if (checking || !info?.updatable) return;
  checking = true;
  failed = false;
  lastCheck = Date.now();
  render();
  try {
    update = await invoke("check_update");
  } catch {
    // Offline or no release yet is no reason to bother the user: the popover says so, the version stays as it was. The backend logs it.
    failed = true;
  }
  if (!failed && mode === "auto" && update && !update.installed && update.version !== autoFailed) {
    try {
      await invoke("install_update");
      update.installed = true;
    } catch {
      // The popup still offers the update by hand. The backend logs it.
      autoFailed = update.version;
    }
  }
  checking = false;
  render();
}

async function setMode(next: UpdateMode) {
  if (next === mode) return;
  try {
    await invoke("set_update_mode", { mode: next });
  } catch (e) {
    return showFailure("update", e);
  }
  mode = next;
  render();
  // An update found while the mode was manual is replaced now.
  if (next === "auto") await check();
}

async function applyUpdate() {
  if (!update || applying) return;
  applying = true;
  render();
  try {
    if (!update.installed) await invoke("install_update");
    await invoke("restart_app");
  } catch (e) {
    showFailure("update", e);
  }
  applying = false;
  render();
  await check();
}

// A newer version that the user has seen in the menu does not come back as the notice when the menu closes.
function closeMenu() {
  clicked = false;
  if (update) dismissed = update.version;
}

// A press of the version closes the menu, and otherwise opens it; the notice that shows is taken as あとで.
function toggle() {
  if (!info) return;
  if (clicked) closeMenu();
  else {
    if (update) dismissed = update.version;
    clicked = true;
  }
  render();
}

function closeByHand() {
  if (!clicked) return;
  closeMenu();
  render();
}

export function initUpdate() {
  $("app-version").onclick = toggle;
  $("update-go").onclick = applyUpdate;
  $("version-go").onclick = applyUpdate;
  $("update-later").onclick = () => {
    dismissed = update?.version ?? null;
    render();
  };
  $("update-recheck").onclick = check;
  $("update-mode-manual").onclick = () => setMode("manual");
  $("update-mode-auto").onclick = () => setMode("auto");
  document.addEventListener("pointerdown", (e) => {
    if (!(e.target as Element).closest("#version-menu, #app-version")) closeByHand();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !composing(e)) closeByHand();
  });
  (async () => {
    try {
      [info, mode] = await Promise.all([invoke("app_info"), invoke("update_mode")]);
    } catch (e) {
      return logError("update", e);
    }
    render();
    await check();
    // Not while the window is hidden; when it is shown again, the check runs if the last one is old.
    setInterval(() => !document.hidden && check(), CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", () => !document.hidden && Date.now() - lastCheck >= CHECK_EVERY_MS && check());
  })();
}
