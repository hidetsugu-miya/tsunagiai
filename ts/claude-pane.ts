import type { ClaudeCodePermissionMode } from "./bindings/ClaudeCodePermissionMode";
import { claudeCodeStarted, closeClaudeCode, hideClaudeCode, isClaudeCodeShowing, showClaudeCode } from "./claude-code.js";
import { $ } from "./dom.js";

export interface ClaudePaneOptions {
  // The id of the pane (Rust names the process by it) and its owner in ts/orca-terminal.ts.
  id: string;
  termId: string;
  restartId: string;
  permissionMode?: ClaudeCodePermissionMode;
  prompt: () => string;
  // When false, `sync()` does nothing (the pane is closed). Defaults to true.
  isOpen?: () => boolean;
  // Extra condition under which an open pane hides the terminal instead of showing it.
  shouldHide?: () => boolean;
}

export function createClaudePane({ id, termId, restartId, permissionMode, prompt, isOpen = () => true, shouldHide = () => false }: ClaudePaneOptions) {
  const sync = () => {
    if (!isOpen()) return;
    const host = $(termId);
    if (shouldHide() || document.hidden || host.getClientRects().length === 0) return hideClaudeCode(id);
    if (!isClaudeCodeShowing(host, id, id)) showClaudeCode(host, { id, permissionMode, prompt: prompt() }, id);
  };

  const hide = () => hideClaudeCode(id);

  const close = () => closeClaudeCode(id, id);

  const init = (onSync = sync) => {
    const restart = $<HTMLButtonElement>(restartId);
    // The button waits until the start has answered, because a restart pressed before would end the one that is starting.
    restart.onclick = () => {
      restart.disabled = true;
      close();
      onSync();
      void claudeCodeStarted(id).then(() => (restart.disabled = false));
    };
    document.addEventListener("visibilitychange", onSync);
  };

  return { sync, hide, close, init };
}
