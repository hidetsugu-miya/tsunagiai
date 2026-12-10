import { addAccount } from "./accounts.js";
import { loadCalendar, resetCalendar } from "./calendar.js";
import { clearRelogin, showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";

// `addAccount` also reloads the inbox (`#threads`), so when the page has no inbox it only logs in and reloads the calendar.
export async function reloginAccount(hint: string | null, button: HTMLButtonElement) {
  if (document.getElementById("threads")) return addAccount(hint, button);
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
