import type { AiUsageSettings } from "./bindings/AiUsageSettings";
import { loadAiUsageLaunchd, mountAiUsageSettings } from "./ai-usage-settings.js";
import { closeUsagePopup, refreshAiUsage, setAiUsageAccountNames, setAiUsageAccountOrder, setAiUsageThresholds, syncAiSettingsButton } from "./ai-usage-tiles.js";
import { showAntigravityTab } from "./antigravity.js";
import { loadModelSettings, showClaudeTab } from "./claude.js";
import { $, span } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { closeHint } from "./hint.js";
import { invoke } from "./ipc.js";
import { initOrcaAccounts, loadOrcaAccounts } from "./orca-accounts.js";
import { createTabController } from "./settings-ui.js";
import { loadPromptState } from "./todo-prompt.js";

export const DEFAULT_AI_USAGE_SETTINGS: AiUsageSettings = {
  dailyPercent: 10,
  reservePercent: 16,
  todayLowPercent: 30,
  reserveOutPercent: 5,
  hotPercent: 80,
  sessionStepPercent: 10,
  fetchIntervalSecs: 180,
  accountNames: {},
  accountOrder: [],
};

export const AI_SETTINGS_TABS = ["usage", "claude", "antigravity"] as const;
export type AiSettingsTab = (typeof AI_SETTINGS_TABS)[number];

const PANEL_IDS: Record<AiSettingsTab, string> = {
  usage: "ai-settings-panel-usage",
  claude: "settings-panel-claude",
  antigravity: "settings-panel-antigravity",
};

let saved: AiUsageSettings = { ...DEFAULT_AI_USAGE_SETTINGS };
let draft: AiUsageSettings = { ...DEFAULT_AI_USAGE_SETTINGS };
let saving = false;
let pendingSave: AiUsageSettings | null = null;
let loadedOnce = false;
let claudeDataLoaded = false;

export const aiSettingsPaneOpen = () => !$("ai-settings-pane").hidden;

const aiSettingsTabs = createTabController({
  tabs: AI_SETTINGS_TABS,
  initial: "usage",
  tablistId: "ai-settings-tabs",
  scrollId: "ai-settings-body",
  orientation: "horizontal",
  tabId: (t) => `ai-settings-tab-${t}`,
  panelId: (t) => PANEL_IDS[t],
  onSelect: (name) => {
    if (name === "usage") {
      drawUsageForm(draft);
      if (!loadedOnce) void loadAiUsageSettings();
      void loadAiUsageLaunchd("ai-usage");
    } else if (name === "claude") {
      showClaudeTab();
      void loadPromptState();
      void loadOrcaAccounts();
      if (!claudeDataLoaded) {
        claudeDataLoaded = true;
        void loadModelSettings();
      }
    } else if (name === "antigravity") {
      showAntigravityTab();
    }
  },
});

export const selectAiSettingsTab = aiSettingsTabs.select;

function clampInt(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.round(v)));
}

function drawUsageForm(s: AiUsageSettings) {
  const mid = s.dailyPercent * 6;
  const res = s.reservePercent;
  const edge = Math.max(0, 100 - mid - res);

  const segMid = $("ai-alloc-seg-mid");
  const segEdge = $("ai-alloc-seg-edge");
  const segRes = $("ai-alloc-seg-res");
  segMid.style.width = `${mid}%`;
  segMid.textContent = mid >= 18 ? `${mid}%` : "";
  segEdge.style.width = `${edge}%`;
  segEdge.textContent = edge >= 12 ? `${edge}%` : "";
  segRes.style.width = `${res}%`;
  segRes.textContent = res >= 12 ? `${res}%` : "";

  const left = $("ai-alloc-thumb-left");
  const right = $("ai-alloc-thumb-right");
  left.style.left = `${mid}%`;
  left.setAttribute("aria-valuenow", String(s.dailyPercent));
  right.style.left = `${100 - res}%`;
  right.setAttribute("aria-valuenow", String(res));

  const legend = $("ai-alloc-legend");
  const dot = (cls: string, label: string, val: string) => {
    const item = span("ai-alloc-leg-item", "");
    item.append(span(`ai-alloc-dot ${cls}`, ""), `${label} ${val}`);
    return item;
  };
  legend.replaceChildren(
    dot("mid", "通常日 ×6:", `${mid}%`),
    dot("edge", "リセット前後日:", `${edge}%`),
    dot("res", "予備枠:", `${res}%`),
  );

  const setVal = (id: string, value: string) => {
    const input = $<HTMLInputElement>(id);
    if (document.activeElement !== input) input.value = value;
  };
  setVal("ai-set-daily", String(s.dailyPercent));
  setVal("ai-set-reserve", String(s.reservePercent));
  $("ai-set-edge").textContent = `${edge}%`;
  setVal("ai-set-today-low", String(s.todayLowPercent));
  setVal("ai-set-reserve-out", String(s.reserveOutPercent));
  setVal("ai-set-hot", String(s.hotPercent));
  setVal("ai-set-step", String(s.sessionStepPercent));
  $<HTMLSelectElement>("ai-set-interval").value = String(s.fetchIntervalSecs);
}

function applyThresholds(s: AiUsageSettings) {
  setAiUsageThresholds(s.hotPercent, s.sessionStepPercent);
}

async function flushSave(next: AiUsageSettings) {
  if (saving) {
    pendingSave = next;
    return;
  }
  saving = true;
  try {
    const stored = await invoke("ai_usage_settings_set", { settings: next });
    saved = stored;
    if (stored.accountNames) setAiUsageAccountNames(stored.accountNames);
    if (stored.accountOrder) setAiUsageAccountOrder(stored.accountOrder);
    if (!pendingSave) {
      draft = { ...stored };
      applyThresholds(stored);
      drawUsageForm(stored);
      void refreshAiUsage();
    }
  } catch (e) {
    draft = { ...saved };
    applyThresholds(saved);
    drawUsageForm(saved);
    showFailure("ai-usage", e);
  } finally {
    saving = false;
    if (pendingSave) {
      const queued = pendingSave;
      pendingSave = null;
      void flushSave(queued);
    }
  }
}

export async function loadAiUsageSettings() {
  try {
    const read = await invoke("ai_usage_settings");
    loadedOnce = true;
    saved = read;
    if (read.accountNames) setAiUsageAccountNames(read.accountNames);
    if (read.accountOrder) setAiUsageAccountOrder(read.accountOrder);
    if (!saving && !pendingSave) {
      draft = { ...read };
      applyThresholds(read);
      drawUsageForm(read);
    }
  } catch (e) {
    logError("ai-usage", e);
  }
}

export function openAiSettingsPane(tab: AiSettingsTab = "usage") {
  closeUsagePopup();
  closeHint();
  $("ai-settings-pane").hidden = false;
  syncAiSettingsButton(true);
  selectAiSettingsTab(tab);
}

export function closeAiSettingsPane() {
  if (!aiSettingsPaneOpen()) return;
  closeHint();
  $("ai-settings-pane").hidden = true;
  syncAiSettingsButton(false);
}

export function toggleAiSettingsPane() {
  if (aiSettingsPaneOpen()) closeAiSettingsPane();
  else openAiSettingsPane("usage");
}

function updateDraft(patch: Partial<AiUsageSettings>, commit: boolean) {
  const next: AiUsageSettings = { ...draft, ...patch };
  if (next.dailyPercent * 6 + next.reservePercent > 100) {
    if (patch.dailyPercent !== undefined) {
      next.reservePercent = Math.max(0, 100 - next.dailyPercent * 6);
    } else {
      next.dailyPercent = Math.max(1, Math.floor((100 - next.reservePercent) / 6));
    }
  }
  draft = next;
  applyThresholds(next);
  drawUsageForm(next);
  if (commit) void flushSave(next);
}

function bindSlider() {
  const track = $("ai-alloc-track");
  for (const id of ["ai-alloc-thumb-left", "ai-alloc-thumb-right"]) {
    const thumb = $(id);
    const side = thumb.dataset.handle;
    const applyClientX = (clientX: number) => {
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
      if (side === "left") {
        const maxDaily = Math.min(16, Math.floor((100 - draft.reservePercent) / 6));
        const dailyPercent = Math.max(1, Math.min(maxDaily, Math.round(pct / 6)));
        updateDraft({ dailyPercent }, false);
      } else {
        const maxRes = Math.min(50, 100 - draft.dailyPercent * 6);
        const reservePercent = Math.max(0, Math.min(maxRes, Math.round(100 - pct)));
        updateDraft({ reservePercent }, false);
      }
    };
    thumb.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      thumb.setPointerCapture(e.pointerId);
      thumb.classList.add("dragging");
      applyClientX(e.clientX);
    });
    thumb.addEventListener("pointermove", (e) => {
      if (!thumb.classList.contains("dragging")) return;
      applyClientX(e.clientX);
    });
    const endDrag = () => {
      if (!thumb.classList.contains("dragging")) return;
      thumb.classList.remove("dragging");
      void flushSave(draft);
    };
    thumb.addEventListener("pointerup", endDrag);
    thumb.addEventListener("pointercancel", endDrag);
    thumb.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const dir = e.key === "ArrowRight" ? 1 : -1;
      if (side === "left") {
        const maxDaily = Math.min(16, Math.floor((100 - draft.reservePercent) / 6));
        const dailyPercent = Math.max(1, Math.min(maxDaily, draft.dailyPercent + dir));
        updateDraft({ dailyPercent }, true);
      } else {
        const maxRes = Math.min(50, 100 - draft.dailyPercent * 6);
        const reservePercent = Math.max(0, Math.min(maxRes, draft.reservePercent - dir));
        updateDraft({ reservePercent }, true);
      }
    });
  }
}

export function initAiSettingsPane() {
  mountAiUsageSettings($("ai-usage-launchd-list"), "ai-usage");
  drawUsageForm(draft);
  bindSlider();
  initOrcaAccounts();

  type NumericSettingKey = "dailyPercent" | "reservePercent" | "todayLowPercent" | "reserveOutPercent" | "hotPercent" | "sessionStepPercent";
  const bindNum = (id: string, key: NumericSettingKey, min: number, max: number) => {
    const input = $<HTMLInputElement>(id);
    input.onchange = () => {
      const value = clampInt(Number(input.value), min, max, draft[key]);
      input.value = String(value);
      updateDraft({ [key]: value }, true);
    };
  };
  bindNum("ai-set-daily", "dailyPercent", 1, 16);
  bindNum("ai-set-reserve", "reservePercent", 0, 50);
  bindNum("ai-set-today-low", "todayLowPercent", 5, 90);
  bindNum("ai-set-reserve-out", "reserveOutPercent", 1, 30);
  bindNum("ai-set-hot", "hotPercent", 50, 100);
  bindNum("ai-set-step", "sessionStepPercent", 5, 20);

  $<HTMLSelectElement>("ai-set-interval").onchange = (e) => {
    const secs = Number((e.currentTarget as HTMLSelectElement).value);
    if (secs === 60 || secs === 180 || secs === 300 || secs === 600) {
      updateDraft({ fetchIntervalSecs: secs }, true);
    }
  };

  $("ai-usage-reset-defaults").onclick = () => {
    draft = { ...DEFAULT_AI_USAGE_SETTINGS, accountNames: saved.accountNames, accountOrder: saved.accountOrder };
    applyThresholds(draft);
    drawUsageForm(draft);
    void flushSave(draft);
  };

  aiSettingsTabs.bind();

  $("ai-settings-pane-close").onclick = closeAiSettingsPane;
  document.addEventListener("pointerdown", (e) => {
    const target = e.target as Element;
    if (
      aiSettingsPaneOpen() &&
      !$("ai-settings-pane").contains(target) &&
      !target.closest("#ai-usage-settings-btn, .pop")
    ) {
      closeAiSettingsPane();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && aiSettingsPaneOpen()) closeAiSettingsPane();
  });

  void loadAiUsageSettings();
}
