// A-46, A-57, J-2: Jira feature tab shown in a window of its own, using the same Jira screen markup and modules as the main window.
import { $ } from "./dom.js";
import { initJiraScreen, showJiraFeature as drawJira } from "./jira.js";
import { jiraWindowHtml } from "./views/jira.js";

let mounted = false;

export function showJiraFeature() {
  if (mounted) return;
  mounted = true;
  $("popout-feature").innerHTML = jiraWindowHtml;
  initJiraScreen();
  drawJira();
}
