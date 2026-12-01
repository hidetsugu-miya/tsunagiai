// A-48 (#1653, #1700): shared per-PC launchd periodic fetcher toggle list for the Settings 「AI 使用量」 card (mounted in Claude tab and reusable in Antigravity tab).
import type { AiUsageLaunchdTarget } from "./bindings/AiUsageLaunchdTarget";
import { el, tag } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";
import { refreshAiUsage } from "./ai-usage-tiles.js";
import { itemRow } from "./settings.js";

interface Mounted {
  container: HTMLElement;
  source: string;
}

const mounted: Mounted[] = [];
let targets: AiUsageLaunchdTarget[] | null = null;
const savingKeys = new Set<string>();
let loadOps = 0;

const targetKey = (environment: string | null) => (environment === null ? "local" : `remote:${environment}`);

function drawOne({ container, source }: Mounted) {
  if (targets === null) {
    container.replaceChildren(itemRow({ name: "確認しています…", meta: "", status: ["off", "確認中"] }));
    return;
  }
  const rows = targets.map((t) => {
    const key = targetKey(t.environment);
    const row = el("item");
    const who = el("who");
    who.append(el("item-name", t.name));
    if (t.error !== null) who.append(el("item-meta warn", t.error));
    const sw = tag("button", "switch");
    sw.type = "button";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", String(t.enabled));
    sw.setAttribute("aria-label", `${t.name} の AI 使用量の定期取得`);
    sw.dataset.aiUsageEnv = key;
    sw.disabled = savingKeys.has(key) || t.error !== null;
    sw.onclick = () => void toggleTarget(t, source, container);
    row.append(who, sw);
    return row;
  });
  container.replaceChildren(...rows);
}

function drawAll() {
  for (const m of mounted) drawOne(m);
}

async function toggleTarget(target: AiUsageLaunchdTarget, source: string, origin: HTMLElement) {
  const key = targetKey(target.environment);
  if (savingKeys.has(key) || target.error !== null) return;
  const prev = target.enabled;
  const next = !prev;
  savingKeys.add(key);
  loadOps++;
  target.enabled = next;
  drawAll();
  try {
    target.enabled = await invoke("ai_usage_launchd_set", { environment: target.environment, enabled: next });
    void refreshAiUsage();
  } catch (e) {
    target.enabled = prev;
    showFailure(source, e);
  } finally {
    savingKeys.delete(key);
    drawAll();
    origin.querySelector<HTMLButtonElement>(`button.switch[data-ai-usage-env="${CSS.escape(key)}"]`)?.focus();
  }
}

export function mountAiUsageSettings(container: HTMLElement, source: string) {
  if (!mounted.some((m) => m.container === container)) mounted.push({ container, source });
  drawOne({ container, source });
}

export async function loadAiUsageLaunchd(source = "claude") {
  if (savingKeys.size > 0) return;
  const op = ++loadOps;
  try {
    const list = await invoke("ai_usage_launchd_list");
    if (op !== loadOps || savingKeys.size > 0) return;
    targets = list;
  } catch (e) {
    if (op !== loadOps) return;
    logError(source, e);
  } finally {
    if (op === loadOps) drawAll();
  }
}
