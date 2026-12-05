import { calendarNeedsLogin, loadCalendar, resetCalendar } from "./calendar.js";
import { syncCalendarNotice } from "./calendar-notice.js";
import { $, tag } from "./dom.js";
import { avatarColor, initials } from "./format.js";
import { confirmUnlink, hintPopup, toggleHint } from "./hint.js";
import { LINK_SVG } from "./icons.js";
import { forgetRemoved, historyIds, load } from "./inbox.js";
import { rows, updateBadge } from "./inbox-rows.js";
import { invoke } from "./ipc.js";
import { currentScreen, setScreen } from "./nav.js";
import { itemRow } from "./settings.js";
import { closeAccountTabs } from "./thread.js";
import { clearRelogin, setRelogin, showFailure } from "./error-card.js";
import { show } from "./view.js";

let inboxIssues: { needsLogin: string[]; failed: Record<string, string> } = { needsLogin: [], failed: {} };
let accounts: string[] = [];

export const accountList = () => accounts;

// `Inbox.accounts` holds the Google accounts only, and `historyIds` has an entry for each account that loaded (an unlink takes its entry out), so the iCloud accounts are read from it (M-13).
export const mailAccountSet = () => new Set([...accounts, ...historyIds.keys()]);

export function renderAccounts({ accounts: list, needsLogin, failed }: { accounts: string[]; needsLogin: string[]; failed: Record<string, string> }) {
  inboxIssues = { needsLogin, failed };
  const changed = list.join("\n") !== accounts.join("\n");
  accounts = list;
  $<HTMLButtonElement>("nav-calendar").disabled = list.length === 0;
  // The minutes of the cards go with the clock of C-8; only a change of the accounts asks for a read and a draw at once.
  if (changed) syncCalendarNotice();
  renderGoogleCard();
  setRelogin("mail", needsLogin, (a) => `${a} は再ログインが必要です`, addAccount);
}

function accountState(a: string) {
  const lines: string[] = [];
  if (a in inboxIssues.failed) lines.push(`受信トレイの読み込みに失敗しました: ${inboxIssues.failed[a]}`);
  if (inboxIssues.needsLogin.includes(a)) lines.push("再ログインが必要です");
  if (calendarNeedsLogin(a)) lines.push("カレンダーの再ログインが必要です");
  const relogin = lines.some((l) => l.includes("再ログイン"));
  const unread = [...rows.values()].filter((r) => r.t.account === a && r.t.unread && r.li.isConnected).length;
  return { lines, relogin, unread };
}

let googleKey = "";
export function renderGoogleCard() {
  if (currentScreen() !== "settings") return;
  const states = accounts.map((a) => [a, accountState(a)] as const);
  const key = JSON.stringify(states);
  if (key === googleKey) return;
  googleKey = key;
  $("google-accounts").replaceChildren(
    ...(states.length
      ? states.map(([a, { lines, relogin, unread }]) => {
          const avatar = tag("span", "avatar", initials(a));
          avatar.style.background = avatarColor(a);
          const status: [string, string] = relogin ? ["warn", "要再ログイン"] : lines.length ? ["warn", "読み込み失敗"] : ["ok", "ログイン中"];
          const actions: HTMLButtonElement[] = [];
          if (relogin) {
            const b = tag("button", "text-btn", "再ログイン") as HTMLButtonElement;
            b.onclick = () => addAccount(a, b);
            actions.push(b);
          }
          const unlink = tag("button", "icon-btn") as HTMLButtonElement;
          unlink.innerHTML = LINK_SVG;
          unlink.setAttribute("aria-label", `${a} の接続を解除`);
          unlink.setAttribute("data-hint", "");
          unlink.onclick = () => confirmUnlink(unlink, a, `${a} をつなぎAIから削除します。Gmail のメールは消えません。`, () => removeAccount(a, unlink));
          actions.push(unlink);
          return itemRow({ avatar, name: a, meta: [...lines, `未読 ${unread}`].join(" · "), warn: lines.length > 0, status, actions });
        })
      : [tag("div", "card-empty", "アカウントはまだありません")]),
  );
}

export async function addAccount(hint: string | null, button: HTMLButtonElement) {
  button.disabled = true;
  try {
    await invoke("login", { loginHint: hint });
    // The accounts changed: weeks kept so far and the calendar lists behind them are stale.
    // The login may have fixed the calendar too; the card must not keep the old state until the calendar is opened.
    resetCalendar(false);
    clearRelogin("calendar");
    await load();
    if (currentScreen() === "calendar") await loadCalendar();
  } catch (e) {
    showFailure("accounts", e);
  } finally {
    button.disabled = false;
  }
}

async function removeAccount(account: string, button: HTMLButtonElement) {
  button.disabled = true;
  try {
    await invoke("remove_account", { account });
  } catch (e) {
    button.disabled = false;
    return showFailure("accounts", e);
  }
  for (const [key, r] of rows) {
    if (r.t.account !== account) continue;
    r.li.remove();
    rows.delete(key);
  }
  historyIds.delete(account);
  forgetRemoved(account);
  closeAccountTabs(account);
  resetCalendar(true);
  clearRelogin("calendar", account);
  updateBadge();
  await load();
  if (currentScreen() !== "calendar") return;
  if (accounts.length === 0) {
    setScreen("mail");
    show("login");
  } else {
    await loadCalendar();
  }
}

export function initAccounts() {
  // The unread count follows every change of the list: load, sync, read toggle, removal.
  new MutationObserver(renderGoogleCard).observe($("threads"), { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  $("login-button").onclick = () => addAccount(null, $<HTMLButtonElement>("login-button"));
  $("google-add").onclick = () => addAccount(null, $<HTMLButtonElement>("google-add"));
  $("google-help").onclick = (e) =>
    toggleHint(
      e.currentTarget as Element,
      hintPopup(
        "Google アカウントの追加",
        [
          ["「アカウントを追加」を押すと、既定のブラウザが開きます"],
          ["Google でログインし、Gmail とカレンダーへのアクセスを許可します"],
          ["受信トレイとカレンダーに、そのアカウントの分が加わります"],
        ],
        "ログインの情報はキーチェーンに保存します",
      ),
    );
}
