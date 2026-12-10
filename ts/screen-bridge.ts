// A-36 (#731): a screen keeps what its fields held before each write itself, because only the screen knows when a change of the owner's makes the way back unusable.
import type { ScreenAnswer } from "./bindings/ScreenAnswer";
import type { ScreenAsk } from "./bindings/ScreenAsk";
import { logError } from "./error-card.js";
import { invoke } from "./ipc.js";

export type Fields = Record<string, string>;

export interface DraftTarget {
  names: readonly string[];
  isOpen(): boolean;
  read(): Fields | Promise<Fields>;
  // Puts the texts into the named fields, which are the screen's own fields only; it saves and sends nothing. A refusal is a thrown error with a Japanese message.
  write(fields: Fields): void | Promise<void>;
}

const targets = new Map<string, DraftTarget>();
const changeListeners = new Map<string, Set<() => void>>();

export function registerDraftTarget(name: string, target: DraftTarget) {
  targets.set(name, target);
}

export function onScreenChanged(what: string, run: () => void) {
  const listeners = changeListeners.get(what) ?? new Set();
  listeners.add(run);
  changeListeners.set(what, listeners);
}

const failed = (error: string): ScreenAnswer => ({ ok: false, error });

async function answerOf(ask: ScreenAsk): Promise<ScreenAnswer> {
  const target = targets.get(ask.target);
  if (!target) return failed(`${ask.target} の画面はまだ使えません`);
  if (!target.isOpen()) return failed(`${ask.target} の画面が開いていません`);
  if (ask.op === "read") return { ok: true, fields: await target.read() };
  const unknown = Object.keys(ask.fields).filter((name) => !target.names.includes(name));
  if (unknown.length) return failed(`欄 ${unknown.join("、")} はありません（${target.names.join("、")}）`);
  await target.write(ask.fields);
  return { ok: true };
}

export function initScreenBridge(isOwnedElsewhere?: (target: string) => boolean) {
  const { listen } = window.__TAURI__.event;
  const isPopout = document.body.id === "popout";
  listen<ScreenAsk>("screen-bridge-ask", ({ payload }) => {
    if (isPopout) {
      if (!targets.has(payload.target)) return;
    } else if (isOwnedElsewhere?.(payload.target)) {
      return;
    }
    answerOf(payload)
      .catch((e) => failed(String(e instanceof Error ? e.message : e)))
      .then((answer) => invoke("screen_bridge_answer", { id: payload.id, answer }))
      .catch((e) => logError("screen-bridge", e));
  });
  listen<string>("screen-bridge-changed", ({ payload }) => {
    for (const run of changeListeners.get(payload) ?? []) {
      try {
        run();
      } catch (e) {
        logError("screen-bridge", e);
      }
    }
  });
}
