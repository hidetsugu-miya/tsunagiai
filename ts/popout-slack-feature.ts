// A-46, A-57: the Slack tab shown in a window of its own: the list, the history of a channel and the thread, with the side menu of the screen (S-19) and the Claude pane (S-7).
// The list is read and drawn by `slack-list.ts` with the ids of the Slack screen, so its CSS draws this too; it reads the list again by its own clock and events, as the screen does.
import { $ } from "./dom.js";
import { initSlackChannel } from "./slack-channel.js";
import { initSlackList, showSlackList } from "./slack-list.js";
import { initSlackSide } from "./slack-side.js";
import { closeThreadClaude, initSlackThread } from "./slack-thread.js";
import { slackWindowHtml } from "./views/slack.js";

let mounted = false;

// Drawn once: a page that is given its tab again (a new name or status) must not take an open thread away.
export function showSlackFeature() {
  if (mounted) return;
  mounted = true;
  $("popout-feature").innerHTML = slackWindowHtml;
  initSlackList();
  initSlackSide();
  initSlackChannel();
  initSlackThread();
  window.addEventListener("beforeunload", closeThreadClaude);
  window.addEventListener("pagehide", closeThreadClaude);
  void showSlackList();
}
