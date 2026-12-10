import { CLAUDE_SVG } from "../icons.js";

export interface ClaudePaneHtmlOptions {
  id: string;
  restart: { id: string };
  term: { id: string };
  label?: string;
  className?: string;
  hidden?: boolean;
  bodyHidden?: boolean;
  before?: string;
  split?: { id: string; min: number; max: number; now: number };
}

export function claudePaneHtml({ id, restart, term, label = "Claude", className, hidden, bodyHidden, before = "", split }: ClaudePaneHtmlOptions) {
  const splitHtml = split
    ? `<div id="${split.id}" class="split-bar" role="separator" aria-orientation="vertical" aria-label="Claude の幅" aria-valuemin="${split.min}" aria-valuemax="${split.max}" aria-valuenow="${split.now}" tabindex="0" hidden><span></span></div>\n`
    : "";
  const cls = className ? `chat-pane ${className}` : "chat-pane";
  const bodyAttr = bodyHidden ? " hidden" : "";
  return `${splitHtml}<aside id="${id}" class="${cls}" aria-label="${label}"${hidden ? " hidden" : ""}>
  ${before}<div class="chat-head"${bodyAttr}>
    ${CLAUDE_SVG}${label}
    <button id="${restart.id}" type="button" class="text-btn chat-clear">やり直す</button>
  </div>
  <div id="${term.id}"${bodyAttr}></div>
</aside>`;
}
