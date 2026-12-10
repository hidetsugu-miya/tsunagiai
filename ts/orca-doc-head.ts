import { tag } from "./dom.js";
import { RELOAD_SVG } from "./icons.js";

export interface OrcaDocHeadOptions {
  className?: string;
  path?: string;
  reloadClass?: string;
  before?: HTMLElement[];
  after?: HTMLElement[];
  appendReload?: boolean;
}

export interface OrcaDocHead {
  head: HTMLDivElement;
  path: HTMLSpanElement;
  reload: HTMLButtonElement;
}

export function orcaDocHead(options: OrcaDocHeadOptions = {}): OrcaDocHead {
  const head = tag("div", options.className ? `orca-edit-head ${options.className}` : "orca-edit-head");
  const path = tag("span", "orca-edit-path", options.path ?? "");
  const reload = tag("button", options.reloadClass ? `icon-btn ${options.reloadClass}` : "icon-btn");
  reload.type = "button";
  reload.setAttribute("aria-label", "再読み込み");
  reload.innerHTML = RELOAD_SVG;
  if (options.before) head.append(...options.before);
  if (options.path !== undefined) head.append(path);
  if (options.after) head.append(...options.after);
  if (options.appendReload) head.append(reload);
  return { head, path, reload };
}
