import { settingsHtml } from "./settings.js";

// Each view is put into #content right after the element named by `after`, which is in index.html or is an earlier view; the order here is the order on the page.
const VIEWS: readonly { after: string; html: string }[] = [{ after: "todo", html: settingsHtml }];

// Before fillIcons and every init*: they look for the elements of the views.
export function mountViews() {
  for (const { after, html } of VIEWS) document.getElementById(after)!.insertAdjacentHTML("afterend", html);
}
