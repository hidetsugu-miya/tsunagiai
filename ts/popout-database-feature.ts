// A-46, A-57: the database tab shown in a window of its own: the connections, the tables, the work pane (records, structure, SQL) and the terminal pane (D-7, D-8).
// It is drawn by `database.ts` with the ids of the database screen, so its CSS draws this too; the changes gathered in a records tab are asked about by `popout.ts` before the window goes.
import { initDatabase, showDatabaseFeature as drawDatabase } from "./database.js";
import { closeAllDatabaseTerminals } from "./database-terminal.js";
import { $ } from "./dom.js";
import { databaseWindowHtml } from "./views/database.js";

let mounted = false;

// Drawn once: a page that is given its tab again (a new name or status) must not take the open tables away.
export function showDatabaseFeature() {
  if (mounted) return;
  mounted = true;
  $("popout-feature").innerHTML = databaseWindowHtml;
  initDatabase();
  window.addEventListener("beforeunload", closeAllDatabaseTerminals);
  window.addEventListener("pagehide", closeAllDatabaseTerminals);
  drawDatabase();
}
