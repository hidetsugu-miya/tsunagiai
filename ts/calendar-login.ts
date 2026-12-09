import { addAccount } from "./accounts.js";
import { loadCalendar, resetCalendar } from "./calendar.js";
import { clearRelogin, showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";

// The window of the calendar tab (A-57) has no inbox on its page, which `addAccount` loads again after the login, so there the login only loads the calendar again.
export async function reloginAccount(hint: string | null, button: HTMLButtonElement) {
  if (document.body.id !== "popout") return addAccount(hint, button);
  button.disabled = true;
  try {
    await invoke("login", { loginHint: hint });
    resetCalendar(false);
    clearRelogin("calendar");
    await loadCalendar();
  } catch (e) {
    showFailure("calendar", e);
  } finally {
    button.disabled = false;
  }
}
