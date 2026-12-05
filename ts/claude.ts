import type { ApiKeyState } from "./bindings/ApiKeyState";
import type { Claude } from "./bindings/Claude";
import type { ClaudeConnection } from "./bindings/ClaudeConnection";
import type { ClaudeSettings } from "./bindings/ClaudeSettings";
import type { Effort } from "./bindings/Effort";
import type { Method } from "./bindings/Method";
import type { Model } from "./bindings/Model";
import { $, tag } from "./dom.js";
import { CLAUDE_SVG, KEY_SVG, LINK_SVG } from "./icons.js";
import { drawUsage } from "./ai-usage-tiles.js";
import { code, confirmUnlink, hintPopup, toggleHint } from "./hint.js";
import { loadAiUsageLaunchd, mountAiUsageSettings } from "./ai-usage-settings.js";
import { invoke } from "./ipc.js";
import { itemRow } from "./settings.js";
import { refreshSlackThread } from "./slack-thread.js";
import { updateAddMode } from "./todo-add.js";
import { promptRow } from "./todo-prompt.js";
import { logError, showFailure } from "./error-card.js";
import { setClaudeReady } from "./view.js";

let claude: Claude | null = null;
export const getClaude = () => claude;

let connection: ClaudeConnection | null = null;
let connectionError: string | null = null;
let keyFormOpen = false;
let keyFormSwitch = false;
let changing = false;
// Only the answer of the latest read is used (as for `saves`).
let reads = 0;
let reading = false;
let connectionAsked = false;

// The radios have no shared name, so the arrow keys move none of them; only pressing a radio picks the method.
// Every `pick` ends in a redraw, which sets the radios back to the method really in use.
function pickRow(row: HTMLElement, method: Method, pick: () => void) {
  const radio = tag("input", "radio");
  radio.type = "radio";
  radio.checked = connection?.method === method;
  radio.disabled = changing;
  radio.setAttribute("aria-label", method === "apiKey" ? "API キーを使う" : "サブスクリプションを使う");
  row.prepend(radio);
  radio.onclick = pick;
  return row;
}

function subscriptionRow(c: Claude) {
  const name = "サブスクリプション";
  switch (c.state) {
    case "ready": {
      const avatar = tag("span", "avatar claude");
      avatar.innerHTML = CLAUDE_SVG;
      const meta = [c.email, c.plan && `${c.plan} プラン`, c.version && `Claude Code ${c.version}`].filter(Boolean).join(" ・ ");
      return itemRow({ avatar, name, meta, status: ["ok", "ログイン中"] });
    }
    case "loggedOut":
      return itemRow({ name, meta: "ログインしていません", warn: true, status: ["warn", "未ログイン"] });
    case "missing":
      return itemRow({ name, meta: "Claude Code が見つかりません", status: ["off", "未導入"] });
    default:
      return itemRow({ name, meta: c.message, warn: true, status: ["warn", "確認できません"] });
  }
}

function keyRow(key: ApiKeyState) {
  const avatar = tag("span", "avatar key");
  avatar.innerHTML = KEY_SVG;
  const billing = "呼び出しごとに課金されます";
  if (key.state === "none") return itemRow({ avatar, name: "API キー", meta: billing, status: ["off", "未登録"] });
  const paste = tag("button", "text-btn", "貼り直す");
  paste.type = "button";
  paste.disabled = changing;
  paste.onclick = () => {
    keyFormOpen = !keyFormOpen;
    keyFormSwitch = false;
    redrawConnection();
    if (keyFormOpen) $("claude-key-input").focus();
  };
  const unlink = tag("button", "icon-btn");
  unlink.innerHTML = LINK_SVG;
  unlink.setAttribute("aria-label", "API キーの接続を解除");
  unlink.setAttribute("data-hint", "");
  unlink.disabled = changing;
  unlink.onclick = () =>
    confirmUnlink(
      unlink,
      "API キー",
      `キーをつなぎAIから削除します。${connection?.method === "apiKey" ? "サブスクリプションに戻しますが、Claude Code はログアウトされたままです。" : ""}Anthropic の Console のキーは残るので、不要なら取り消してください。`,
      () => changeConnection(() => invoke("claude_key_delete")),
    );
  const actions = [paste, unlink];
  switch (key.state) {
    case "ready":
      return itemRow({ avatar, name: "API キー", meta: `${key.workspaceId ? `ワークスペース ${key.workspaceId} ・ ` : ""}${billing}`, status: ["ok", "確認済み"], actions });
    case "unverified":
      return itemRow({ avatar, name: "API キー", meta: key.message, warn: true, status: ["warn", "確認できません"], actions });
    default:
      return itemRow({ avatar, name: "API キー", meta: key.message, warn: true, status: ["warn", "使えません"], actions });
  }
}

function connectionRows() {
  const c = connection;
  if (c === null && connectionError !== null) return [itemRow({ name: "接続", meta: connectionError, warn: true, status: ["warn", "確認できません"] })];
  if (c === null) return [itemRow({ name: "確認しています…", meta: "", status: ["off", "確認中"] })];
  return [
    pickRow(subscriptionRow(c.subscription), "subscription", pickSubscription),
    pickRow(keyRow(c.apiKey), "apiKey", pickKey),
  ];
}

function pickSubscription() {
  keyFormOpen = false;
  if (connection?.method === "subscription") return redrawConnection();
  changeConnection(() => invoke("claude_method_set", { method: "subscription" }));
}

function pickKey() {
  if (connection?.apiKey.state === "none" || connection?.apiKey.state === "rejected") {
    keyFormOpen = true;
    keyFormSwitch = true;
    redrawConnection();
    return $("claude-key-input").focus();
  }
  keyFormOpen = false;
  if (connection?.method === "apiKey") return redrawConnection();
  changeConnection(() => invoke("claude_method_set", { method: "apiKey" }));
}

// A failure shows its error and the field stays open. A change that was made but left something undone answers it as text (the key was saved,
// but Claude Code could not be shown to be logged out): the field closes and the text is shown as a failure card.
async function changeConnection(change: () => Promise<string | null>) {
  if (changing) return;
  changing = true;
  redrawConnection();
  let failed = false;
  let remaining: string | null = null;
  try {
    remaining = await change();
  } catch (e) {
    failed = true;
    showFailure("claude", e);
  }
  changing = false;
  await loadConnection();
  if (!failed) keyFormOpen = false;
  redrawConnection();
  if (remaining) showFailure("claude", remaining);
}

function applyClaude(next: Claude | null) {
  claude = next;
  setClaudeReady(next?.state === "ready");
  drawUsage();
  redrawConnection();
  updateAddMode();
  refreshSlackThread();
}

let modelSettings: ClaudeSettings | null = null;
// The selects wait while a save is on its way, as saves would share one temporary file.
let savingModel = false;
// A read that began before a save must not draw over it.
let saves = 0;

type Purpose = keyof ClaudeSettings;

const PURPOSES: { key: Purpose; name: string; meta: string }[] = [
  { key: "slackSummary", name: "Slack の要約", meta: "Slack のメッセージから Todo を作るとき" },
  { key: "mailSummary", name: "メールの要約", meta: "メール詳細の AI 要約" },
  { key: "orcaHandoff", name: "Orca に渡す要約", meta: "Orca に渡すペインで、渡す内容を要約するとき" },
];

const MODELS: [Model, string][] = [["haiku", "Haiku"], ["sonnet", "Sonnet"], ["opus", "Opus"]];
const EFFORTS: [Effort, string][] = [["low", "low"], ["medium", "medium"], ["high", "high"], ["xhigh", "xhigh"], ["max", "max"]];

// The model and effort selects of one purpose. `name` is the purpose's name for the labels (none: the labels are just "モデル" and "effort").
function purposeSelects(purpose: Purpose, name: string) {
  const now = modelSettings![purpose];
  const select = <T extends string>(kind: "model" | "effort", options: [T, string][], value: T) => {
    const el = tag("select");
    el.setAttribute("aria-label", name ? `${name}の${kind === "model" ? "モデル" : " effort"}` : kind === "model" ? "モデル" : "effort");
    el.dataset.purpose = purpose;
    el.dataset.kind = kind;
    for (const [v, text] of options) el.append(new Option(text, v, false, v === value));
    if (kind === "effort") el.dataset.effort = value;
    el.disabled = savingModel;
    el.onchange = () => {
      if (kind === "effort") el.dataset.effort = el.value;
      saveModel(purpose, kind === "model" ? { model: el.value as Model } : { effort: el.value as Effort }, el);
    };
    return el;
  };
  return [select("model", MODELS, now.model), select("effort", EFFORTS, now.effort)];
}

function modelBlock() {
  if (modelSettings === null) return [];
  const note = tag("div", "item-meta model-note", "次の呼び出しから使います。デフォルトは Sonnet と medium");
  const grid = tag("div", "model-grid");
  grid.append(tag("div", "th", "用途"), tag("div", "th", "モデル"), tag("div", "th", "effort"));
  for (const p of PURPOSES) {
    const who = tag("div", "who");
    who.append(tag("div", "", p.name), tag("div", "item-meta", p.meta));
    grid.append(who, ...purposeSelects(p.key, p.name));
  }
  return [note, grid];
}

const MODEL_SLOTS: [string, Purpose][] = [["handoff-model", "orcaHandoff"]];

// The pane of A-9 is drawn in the mail, the Todo and the Slack thread at once, each with a slot of the same id, so every element of the id is drawn, not the first one `$` finds.
function redrawModelSlot(id: string, onlyEmpty = false) {
  const purpose = MODEL_SLOTS.find(([slot]) => slot === id)![1];
  for (const slot of document.querySelectorAll<HTMLElement>(`[id="${id}"]`)) {
    if (!onlyEmpty || slot.childElementCount === 0) slot.replaceChildren(...(modelSettings === null ? [] : purposeSelects(purpose, "")));
  }
}

const modelSelects = () => [...document.querySelectorAll<HTMLSelectElement>("select[data-purpose]")];

function syncModelSelects() {
  for (const el of modelSelects()) {
    const now = modelSettings?.[el.dataset.purpose as Purpose];
    if (now) el.value = now[el.dataset.kind as "model" | "effort"];
    if (el.dataset.kind === "effort") el.dataset.effort = el.value;
    el.disabled = savingModel;
  }
}

// The selects are not drawn again by the save itself, so the one the user operated keeps its place and gets the focus back that disabling it took away.
// When the card was drawn again meanwhile (a read of the saved settings), the operated select is gone, and the select of the same purpose and kind that is shown gets the focus.
// A change of the model sends the model alone, and Rust saves the effort the model is recommended with; a change of the effort sends both.
async function saveModel(purpose: Purpose, change: { model: Model } | { effort: Effort }, operated: HTMLSelectElement) {
  if (savingModel || modelSettings === null) return;
  savingModel = true;
  saves++;
  for (const el of modelSelects()) el.disabled = true;
  try {
    modelSettings = await invoke("claude_model_settings_save", "model" in change ? { purpose, model: change.model } : { purpose, model: modelSettings[purpose].model, effort: change.effort });
  } catch (e) {
    showFailure("claude", e);
  } finally {
    savingModel = false;
    syncModelSelects();
    const { purpose: p, kind } = operated.dataset;
    (operated.isConnected ? operated : modelSelects().find((el) => el.dataset.purpose === p && el.dataset.kind === kind && el.offsetParent !== null))?.focus();
  }
}

export function showModelSlot(id: string) {
  if (modelSettings === null) loadModelSettings();
  else redrawModelSlot(id, true);
}

// A read that a save overtook is dropped: the save's answer is newer.
export async function loadModelSettings() {
  const started = saves;
  let read: ClaudeSettings;
  try {
    read = await invoke("claude_model_settings");
  } catch (e) {
    return logError("claude", e);
  }
  if (savingModel || saves !== started) return;
  modelSettings = read;
  redrawModels();
  for (const [id] of MODEL_SLOTS) redrawModelSlot(id);
}

function redrawConnection() {
  $("claude-items").replaceChildren(...connectionRows());
  $("claude-key").hidden = !keyFormOpen;
  $<HTMLButtonElement>("claude-recheck").disabled = changing || reading;
  $("claude-key").querySelector("button")!.disabled = changing || connection === null;
}

function redrawModels() {
  $("claude-models").replaceChildren(...modelBlock());
}

export function redrawPromptRow() {
  $("claude-prompt").replaceChildren(promptRow());
}

export async function refreshClaude() {
  const read = ++reads;
  reading = true;
  applyClaude(null);
  let next: Claude;
  try {
    next = await invoke("claude_status");
  } catch (e) {
    next = { state: "failed", message: String(e) };
  }
  if (read !== reads) return;
  reading = false;
  applyClaude(next);
}

async function loadConnection() {
  connectionAsked = true;
  const read = ++reads;
  reading = true;
  connection = null;
  connectionError = null;
  applyClaude(null);
  try {
    const next = await invoke("claude_connection");
    if (read !== reads) return;
    reading = false;
    connection = next;
    applyClaude(next.claude);
  } catch (e) {
    if (read !== reads) return;
    reading = false;
    connectionError = String(e);
    logError("claude", e);
    applyClaude({ state: "failed", message: String(e) });
  }
}

// A start without the settings never asks, so it never asks Anthropic about a key.
export function showClaudeTab() {
  if (!connectionAsked) loadConnection();
  void loadAiUsageLaunchd("claude");
}

export function initClaude() {
  redrawConnection();
  redrawPromptRow();
  mountAiUsageSettings($("claude-ai-usage"), "claude");
  $("claude-recheck").onclick = loadConnection;
  $("claude-key").onsubmit = async (e) => {
    e.preventDefault();
    if (changing) return;
    const input = $<HTMLInputElement>("claude-key-input");
    const key = input.value;
    const switchTo = keyFormSwitch;
    // The key is never shown: the field is emptied as soon as it is read.
    input.value = "";
    await changeConnection(async () => (await invoke("claude_key_save", { key, switch: switchTo })).logoutError);
    if (keyFormOpen) input.focus();
  };
  $("claude-help").onclick = (e) =>
    toggleHint(
      e.currentTarget as Element,
      hintPopup(
        "Claude の使い方",
        [
          ["Claude Code を入れる"],
          ["ターミナルで ", code("claude auth login"), " を実行してログインする（サブスクリプション）"],
          ["API キーを使うときは、Anthropic の Console で、ワークスペースに限定したキーを作る"],
          ["キーを貼って「確認して保存」を押す。キーは OS の資格情報の保管場所に入れ、画面には出さない。キーに切り替えると、この端末の Claude Code はログアウトされる（戻すときは ", code("claude auth login"), "）"],
          ["↻ で状態を確かめ直す"],
        ],
        "Slack のメッセージとそのスレッドの、送信者の ID と本文のテキスト（Todoist のプロジェクトの ID と名前を添えて）と、「AI 要約」を押したメールの件名、差出人、日時、本文を、要約のため Anthropic に送ります。Orca に渡すペインで渡す内容を要約するときは、カードに出ている内容（Slack のスレッド）を、「Orca に渡す」を押したときだけ送ります。書いた指示は送りません。モデルと effort は、Slack の要約、メールの要約、Orca に渡す要約のそれぞれに選べます",
      ),
    );
}
