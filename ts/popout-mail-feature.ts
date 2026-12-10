// A-46, A-57: Mail feature tab shown in a popout window of its own, using the same mail screen markup and modules as the main window.
import { $ } from "./dom.js";
import { initInbox, load } from "./inbox.js";
import { invoke } from "./ipc.js";
import { closeMailClaude } from "./mail-claude.js";
import { initMailCompose } from "./mail-compose.js";
import { initThread } from "./thread.js";
import { setClaudeReady } from "./view.js";
import { mailWindowHtml } from "./views/mail.js";

export interface MailFeaturePage {
  fail: (e: unknown) => void;
}

let mounted = false;

export function showMailFeature(_shown?: MailFeaturePage) {
  if (mounted) return;
  mounted = true;
  // Remove #popout-mail's #thread before inserting mailWindowHtml so #thread and its descendant IDs stay unique.
  $("popout-mail").replaceChildren();
  $("popout-feature").innerHTML = mailWindowHtml;
  initInbox();
  initThread();
  initMailCompose();
  window.addEventListener("beforeunload", closeMailClaude);
  window.addEventListener("pagehide", closeMailClaude);
  invoke("claude_status").then(
    (status) => setClaudeReady(status.state === "ready"),
    () => setClaudeReady(false),
  );
  void load();
}
