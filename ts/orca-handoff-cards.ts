// The content a Slack thread hands to Orca (A-9): a title, the line under it, and the text as plain text. Rust quotes it in the prompt (`orca_handoff`); nothing here is drawn as HTML.
import type { HandoffKind } from "./bindings/HandoffKind";
import type { ThreadMessage } from "./bindings/ThreadMessage";
import { formatDetailDate } from "./format.js";
import { slackMs } from "./slack-view.js";

export interface HandoffCard {
  kind: HandoffKind;
  title: string;
  // The line under the title in the card.
  meta: string;
  body: string;
}

// The thread as the screen shows it (and as S-7 gives it to Claude Code): the sender's name, the time and the text of each message.
export function slackCard(channelName: string, messages: ThreadMessage[]): HandoffCard {
  const body = messages.map((m) => `${m.name}  ${formatDetailDate(slackMs(m.ts))}\n${m.text}`).join("\n\n");
  const names = [...new Set(messages.map((m) => m.name))];
  const who = names.length === 0 ? "不明" : names.length === 1 ? names[0] : `${names[0]} ほか`;
  return { kind: "slack", title: `#${channelName} のスレッド`, meta: `${who} ・ ${messages.length} 件`, body };
}
