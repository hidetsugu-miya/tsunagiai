// A-46, A-57: the window of the Slack tab holds the three views of the Slack body and no other screen, so there is nothing for `show` of `view.ts` to hide and show by the ids of the screens.
import { $ } from "./dom.js";
import { isAway } from "./orca-popout.js";
import { featureTabId } from "./orca-project-tabs.js";
import { show } from "./view.js";

export const inSlackWindow = () => document.body.id === "popout";

// The window of the Slack tab makes the full reads of the list, so the main window, which draws the badge and the cards from the same list, only takes what Rust holds meanwhile (S-5).
export const slackTabAway = () => !inSlackWindow() && isAway(featureTabId("slack"));

export function showSlack(view: "slack-list" | "slack-channel" | "slack-thread") {
  if (!inSlackWindow()) return show(view);
  for (const id of ["slack-list", "slack-channel", "slack-thread"]) $(id).hidden = id !== view;
}
