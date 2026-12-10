import type { OrcaAccounts } from "./bindings/OrcaAccounts";
import { $, tag } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";
import { openAccountAddTerminal } from "./orca.js";
import { itemRow } from "./settings.js";

const SOURCE = "orca-accounts";
const SYSTEM = "system";

interface Target {
  environment: string | null;
  name: string;
  view: OrcaAccounts | null;
  error: string | null;
  busy: boolean;
  adding: boolean;
  // Only the answer of the latest read or select of this PC is used.
  ops: number;
}

const newTarget = (environment: string | null, name: string): Target => ({ environment, name, view: null, error: null, busy: false, adding: false, ops: 0 });

let targets: Target[] = [newTarget(null, "この Mac")];
let readSeq = 0;

const selectId = (index: number) => `orca-account-select-${index}`;

function addButton(t: Target, index: number) {
  const button = tag("button", "text-btn", "追加");
  button.id = `orca-account-add-${index}`;
  button.setAttribute("aria-label", `${t.name} に Claude アカウントを追加`);
  button.onclick = () => void addAccount(t);
  return button;
}

function accountSelect(t: Target, index: number, view: OrcaAccounts) {
  const select = tag("select", "ai-sel-in");
  select.id = selectId(index);
  select.setAttribute("aria-label", `${t.name} の Claude アカウント`);
  select.disabled = t.busy;
  for (const a of view.accounts) select.append(new Option(a.email || a.id, a.id));
  select.append(new Option("システムの既定", SYSTEM));
  select.value = view.activeAccountId !== null && view.accounts.some((a) => a.id === view.activeAccountId) ? view.activeAccountId : SYSTEM;
  select.onchange = () => void chooseAccount(t, select.value);
  return select;
}

function row(t: Target, index: number) {
  const { name, view } = t;
  if (t.error !== null) return itemRow({ name, meta: t.error, warn: true, status: ["off", "未接続"] });
  if (view === null) return itemRow({ name, meta: "", status: ["off", "確認中"] });
  if (!view.reachable) return itemRow({ name, meta: "", status: ["off", "未接続"] });
  if (view.accounts.length === 0) return itemRow({ name, meta: "", status: ["warn", "未登録"], actions: [addButton(t, index)] });
  const item = itemRow({ name, meta: "", status: ["ok", "選択中"], actions: [addButton(t, index)] });
  item.insertBefore(accountSelect(t, index, view), item.querySelector(".status"));
  return item;
}

function draw() {
  $("orca-accounts-items").replaceChildren(...targets.map(row));
}

// The login goes on by hand in the terminal; ↻ reads the machine again afterwards.
async function addAccount(t: Target) {
  if (t.adding) return;
  t.adding = true;
  try {
    await openAccountAddTerminal(t.environment);
  } catch (e) {
    showFailure(SOURCE, e);
  }
  t.adding = false;
}

async function chooseAccount(t: Target, account: string) {
  const index = targets.indexOf(t);
  const op = ++t.ops;
  t.busy = true;
  draw();
  try {
    const view = await invoke("orca_account_select", { environment: t.environment, account });
    if (op === t.ops) t.view = view;
  } catch (e) {
    showFailure(SOURCE, e);
  }
  if (op === t.ops) t.busy = false;
  draw();
  $(selectId(index))?.focus();
}

async function readTarget(t: Target, seq: number) {
  const op = ++t.ops;
  try {
    const view = await invoke("orca_account_list", { environment: t.environment });
    if (op !== t.ops || seq !== readSeq) return;
    t.view = view;
    t.error = null;
  } catch (e) {
    if (op !== t.ops || seq !== readSeq) return;
    t.view = null;
    t.error = String(e);
  }
  draw();
}

// The PCs are the saved environments that hold the server (A-33): the only ones whose Orca this app can ask.
export async function loadOrcaAccounts() {
  const seq = ++readSeq;
  let environments: string[] = [];
  try {
    environments = (await invoke("formation_consents")).map((c) => c.environment);
  } catch (e) {
    logError(SOURCE, e);
  }
  if (seq !== readSeq) return;
  const known = new Map(targets.map((t) => [t.environment, t]));
  targets = [targets[0], ...environments.map((env) => known.get(env) ?? newTarget(env, env))];
  draw();
  await Promise.all(targets.map((t) => readTarget(t, seq)));
}

export function initOrcaAccounts() {
  draw();
  $("orca-accounts-reload").onclick = () => void loadOrcaAccounts();
}
