import { HELP_SVG } from "../icons.js";

export interface TabItem {
  id: string;
  controls: string;
  label: string;
  dot?: boolean;
}

export function tabListHtml({
  id,
  label,
  buttonClass,
  orientation,
  tabs,
}: {
  id: string;
  label: string;
  buttonClass: string;
  orientation?: "vertical" | "horizontal";
  tabs: readonly TabItem[];
}): string {
  const orient = orientation ? ` aria-orientation="${orientation}"` : "";
  const buttons = tabs
    .map(
      (t, i) =>
        `<button id="${t.id}" class="${buttonClass}" type="button" role="tab" aria-controls="${t.controls}" aria-selected="${i === 0}"${i === 0 ? "" : ' tabindex="-1"'}>${t.label}${t.dot ? '<span class="tab-dot" hidden></span>' : ""}</button>`,
    )
    .join("\n          ");
  return `<div id="${id}" role="tablist" aria-label="${label}"${orient}>\n          ${buttons}\n        </div>`;
}

export function cardHeadHtml({
  title,
  logo,
  extra = "",
  help,
}: {
  title: string;
  logo?: { kind: string; content: string };
  extra?: string;
  help?: { id: string; label: string };
}): string {
  const logoHtml = logo ? `<span class="logo ${logo.kind}">${logo.content}</span>` : "";
  const helpHtml = help
    ? `<button id="${help.id}" class="icon-btn" type="button" data-hint aria-label="${help.label}" aria-expanded="false">${HELP_SVG}</button>`
    : "";
  return `<div class="card-head"><h2>${logoHtml}${title}</h2>${extra}${helpHtml}</div>`;
}
