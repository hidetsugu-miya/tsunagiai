// `onEnd` is told when the process ends by itself with the exit code 0 (not when its start failed or it ended with an exit code or a signal, which stay drawn in the terminal), so a screen can drop the pane.
import type { ClaudeCodePermissionMode } from "./bindings/ClaudeCodePermissionMode";
import { hideTerminals, isShowing, releaseTerminal, showTerminals, whenStarted } from "./orca-terminal.js";

export interface ClaudeCodeOptions {
  // The id of the pane: Rust names the process by it, and starting an id again ends the process it had.
  id: string;
  builtinTools?: boolean;
  permissionMode?: ClaudeCodePermissionMode;
  // 1 to 20,000 characters, passed as `claude [prompt]`. A text that a screen built from data puts that data inside a quote.
  prompt?: string | null;
  onEnd?: () => void;
}

export function showClaudeCode(host: HTMLElement, options: ClaudeCodeOptions, owner: string) {
  host.classList.add("claude-code-pane");
  const id = options.id;
  const pty = {
    builtinTools: options.builtinTools ?? false,
    permissionMode: options.permissionMode ?? "manual",
    prompt: options.prompt ?? null,
    onEnd: options.onEnd,
  };
  showTerminals([{ id, source: { kind: "pty", handle: id, path: "", environment: null, pty }, host }], id, owner);
}

export function isClaudeCodeShowing(host: HTMLElement, id: string, owner: string) {
  return isShowing({ id, source: { kind: "pty", handle: id, path: "", environment: null }, host }, owner);
}

export function hideClaudeCode(owner: string) {
  hideTerminals(owner);
}

export function closeClaudeCode(id: string, owner: string): boolean {
  return releaseTerminal(id, owner);
}

// Resolves when the start of the process of the pane `id` has answered, so a screen can leave a restart alone until then.
export const claudeCodeStarted = whenStarted;
