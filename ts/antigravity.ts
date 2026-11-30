// A-53 (#1701): the Antigravity tab of the settings (local `agy` CLI detection & version check, and shared per-PC AI usage periodic fetcher switches).
import type { AntigravityStatus } from "./bindings/AntigravityStatus";
import { loadAiUsageLaunchd, mountAiUsageSettings } from "./ai-usage-settings.js";
import { $, tag } from "./dom.js";
import { logError } from "./error-card.js";
import { code, hintPopup, toggleHint } from "./hint.js";
import { AGENT_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { itemRow } from "./settings.js";

// The last status read from Rust; null while reading or after a failure.
let status: AntigravityStatus | null = null;
// Why the read failed; null otherwise.
let statusError: string | null = null;
// Sequence counter so only the latest read draws.
let reads = 0;
// Whether a read is currently in flight.
let reading = false;
// Whether the tab has already asked once.
let asked = false;

function statusRow() {
  if (status === null && statusError !== null) {
    return itemRow({ name: "Antigravity CLI", meta: statusError, warn: true, status: ["warn", "確認できません"] });
  }
  if (status === null) {
    return itemRow({ name: "確認しています…", meta: "", status: ["off", "確認中"] });
  }
  if (status.installed) {
    const avatar = tag("span", "avatar antigravity");
    avatar.innerHTML = AGENT_SVG;
    const meta = [status.version, status.path].filter(Boolean).join(" ・ ");
    return itemRow({ avatar, name: "Antigravity CLI", meta, status: ["ok", "利用可能"] });
  }
  return itemRow({ name: "Antigravity CLI", meta: "agy が見つかりません", status: ["off", "未インストール"] });
}

function redraw() {
  $("antigravity-items").replaceChildren(statusRow());
  $<HTMLButtonElement>("antigravity-recheck").disabled = reading;
}

async function loadStatus() {
  asked = true;
  const read = ++reads;
  reading = true;
  status = null;
  statusError = null;
  redraw();
  try {
    const next = await invoke("antigravity_status");
    if (read !== reads) return;
    reading = false;
    status = next;
    redraw();
  } catch (e) {
    if (read !== reads) return;
    reading = false;
    statusError = String(e);
    logError("antigravity", e);
    redraw();
  }
}

export function showAntigravityTab() {
  if (!asked) void loadStatus();
  void loadAiUsageLaunchd("antigravity");
}

export function initAntigravity() {
  redraw();
  mountAiUsageSettings($("antigravity-ai-usage"), "antigravity");
  $("antigravity-recheck").onclick = () => void loadStatus();
  $("antigravity-help").onclick = (e) =>
    toggleHint(
      e.currentTarget as Element,
      hintPopup(
        "Antigravity の設定方法",
        [
          ["Antigravity CLI（", code("agy"), "）をインストールする"],
          [code("~/.local/bin/agy"), "、", code("PATH"), "、", code("/usr/local/bin"), "、", code("/opt/homebrew/bin"), " の順で探します"],
          ["「確認する」で状態を確かめ直す"],
        ],
        "スキルや Plugins のタブから Antigravity を起動するときや、フッターの AI 使用量を表示するときに使います",
      ),
    );
}
