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
// The popover was opened by a press of the version: an outside press and Esc close it. One that opened by itself for a newer version is closed by あとで or by the version only.
let clicked = false;

function status(): [string, string] {
  if (!info?.updatable) return ["off", "対応していません"];
  if (checking) return ["off", "確認中"];
  if (failed) return ["off", "確認できません"];
  if (!update) return ["ok", "最新"];
  return ["warn", update.installed ? `再起動で v${update.version} になります` : `v${update.version} があります`];
}

const goLabel = (u: UpdateInfo) => (u.installed ? "再起動" : "更新して再起動");

const isOpen = () => clicked || (update !== null && update.version !== dismissed);

// The toast stacks above the popover while it shows (--toast-bottom); the popover takes no focus.
function render() {
  if (!info) return;
  const open = isOpen();
  const [kind, label] = status();
  const pending = update !== null;
  const ver = $("app-version");
  ver.querySelector<HTMLElement>(".ver-text")!.textContent = update ? `v${info.version} → v${update.version}` : `v${info.version}`;
  ver.querySelector<HTMLElement>(".ver-dot")!.hidden = !pending;
  ver.classList.toggle("has-update", pending);
  if (update) ver.setAttribute("aria-label", `v${info.version}（v${update.version} があります）`);
  else ver.removeAttribute("aria-label");
  ver.setAttribute("aria-expanded", String(open));
  $("update-pop-title").textContent = update ? (update.installed ? "新しい版の準備ができました" : `v${update.version} があります`) : `v${info.version}`;
  const state = $("update-status");
  state.className = `status ${kind}`;
  state.textContent = label;
  $("update-pop-text").textContent = update ? (update.installed ? `再起動すると v${update.version} になります` : "入れ替えて再起動します") : "現在の版";
  $("update-mode").hidden = !info.updatable;
  $("update-mode-manual").setAttribute("aria-pressed", String(mode === "manual"));
  $("update-mode-auto").setAttribute("aria-pressed", String(mode === "auto"));
  $("update-actions").hidden = !update;
  if (update) {
    const go = $<HTMLButtonElement>("update-go");
    go.textContent = goLabel(update);
    go.disabled = applying;
  }
  $<HTMLButtonElement>("update-recheck").disabled = checking || !info.updatable;
  const pop = $("update-pop");
  pop.hidden = !open;
  const root = document.documentElement.style;
  if (pop.hidden) root.removeProperty("--toast-bottom");
  else root.setProperty("--toast-bottom", `${48 + pop.offsetHeight + 8}px`);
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

// A press of the version closes what is open (a popover that opened by itself counts as あとで for its version), and opens it when it is closed.
function toggle() {
  if (!info) return;
  if (isOpen()) {
    clicked = false;
    if (update) dismissed = update.version;
  } else {
    clicked = true;
  }
  render();
}

function closeByHand() {
  if (!clicked) return;
  clicked = false;
  render();
}

export function initUpdate() {
  $("app-version").onclick = toggle;
  $("update-go").onclick = applyUpdate;
  $("update-later").onclick = () => {
    dismissed = update?.version ?? null;
    clicked = false;
    render();
  };
  $("update-recheck").onclick = check;
  $("update-mode-manual").onclick = () => setMode("manual");
  $("update-mode-auto").onclick = () => setMode("auto");
  document.addEventListener("pointerdown", (e) => {
    if (!(e.target as Element).closest("#update-pop, #app-version")) closeByHand();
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
