// Rust quotes it in the prompt (`orca_handoff`); nothing here is drawn as HTML.
import type { HandoffKind } from "./bindings/HandoffKind";
import type { ThreadMessage } from "./bindings/ThreadMessage";
import { formatDetailDate } from "./format.js";
import { slackMs } from "./slack-view.js";

export interface HandoffCard {
  kind: HandoffKind;
  title: string;
  meta: string;
  body: string;
}

export function slackCard(channelName: string, messages: ThreadMessage[]): HandoffCard {
  const body = messages.map((m) => `${m.name}  ${formatDetailDate(slackMs(m.ts))}\n${m.text}`).join("\n\n");
  const names = [...new Set(messages.map((m) => m.name))];
  const who = names.length === 0 ? "不明" : names.length === 1 ? names[0] : `${names[0]} ほか`;
  return { kind: "slack", title: `#${channelName} のスレッド`, meta: `${who} ・ ${messages.length} 件`, body };
}
