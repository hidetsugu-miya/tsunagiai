import { aiSettingsHtml } from "./ai-settings.js";
import { calendarHtml } from "./calendar.js";
import { databaseHtml } from "./database.js";
import { jiraHtml } from "./jira.js";
import { leftNavHtml } from "./left-nav.js";
import { mailHtml } from "./mail.js";
import { orcaHtml } from "./orca.js";
import { promptHtml } from "./prompt.js";
import { settingsHtml } from "./settings.js";
import { slackHtml } from "./slack.js";
import { todoHtml } from "./todo.js";

// Each view is put into #content right after the element named by `after`, which is in index.html or is an earlier view; the order here is the order on the page.
const VIEWS: readonly { after: string; html: string }[] = [
  { after: "error-cards", html: mailHtml },
  { after: "mail-screen", html: calendarHtml },
  { after: "calendar", html: todoHtml },
  { after: "todo", html: settingsHtml },
  { after: "settings", html: promptHtml },
  { after: "prompt", html: slackHtml },
  { after: "slack-screen", html: databaseHtml },
  { after: "database", html: jiraHtml },
  { after: "jira", html: orcaHtml },
  { after: "orca", html: aiSettingsHtml },
];

// Before fillIcons and every init*: they look for the elements of the views.
export function mountViews() {
  document.getElementById("left-nav")!.insertAdjacentHTML("beforeend", leftNavHtml);
  for (const { after, html } of VIEWS) document.getElementById(after)!.insertAdjacentHTML("afterend", html);
}
