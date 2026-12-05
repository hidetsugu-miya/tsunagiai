import { tag } from "./dom.js";
import { FOLDER_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { closeMenu, showMenu } from "./menu.js";
import { openBrowseDialog } from "./orca-browse.js";
import { showFailure } from "./error-card.js";

export function openAddProject(anchor: Element, environments: string[], added: () => void) {
  const pop = tag("div", "menu orca-add-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "プロジェクトを追加");
  const place = tag("select");
  place.setAttribute("aria-label", "場所");
  place.append(new Option("この Mac"));
  for (const name of environments) place.append(new Option(name));
  const field = tag("label", "orca-add-field");
  field.append(tag("span", "", "場所"), place);
  const pick = tag("button", "orca-add-pick");
  pick.type = "button";
  pick.innerHTML = FOLDER_SVG;
  pick.append(tag("span", "", "フォルダを選ぶ…"));
  pop.append(field, pick);

  pick.onclick = async () => {
    const environment = place.selectedIndex === 0 ? null : environments[place.selectedIndex - 1];
    closeMenu();
    if (environment !== null) {
      openBrowseDialog(environment, anchor, added);
      return;
    }
    try {
      if (await invoke("orca_project_add_here")) added();
    } catch (e) {
      showFailure("orca-add", e);
    }
  };

  showMenu(anchor, pop);
  pick.focus();
}
