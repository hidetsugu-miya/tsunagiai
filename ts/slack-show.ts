// A-46, A-57: the window of the Slack tab holds the three views of the Slack body and no other screen, so there is nothing for `show` of `view.ts` to hide and show by the ids of the screens.
import { $ } from "./dom.js";
import { show } from "./view.js";

export const inSlackWindow = () => document.body.id === "popout";

export function showSlack(view: "slack-list" | "slack-channel" | "slack-thread") {
  if (!inSlackWindow()) return show(view);
  for (const id of ["slack-list", "slack-channel", "slack-thread"]) $(id).hidden = id !== view;
}
