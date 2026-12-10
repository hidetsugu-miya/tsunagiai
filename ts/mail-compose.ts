import { $, tag } from "./dom.js";
import { applySync, hasMainNav, hasNoAccount, inboxAccounts, showMailView } from "./inbox.js";
import { invoke } from "./ipc.js";
import { initMailClaude, setMailKey } from "./mail-claude.js";
import { addDraftSide, clearUndo, type DraftSide, refreshUndo } from "./mail-draft.js";
import { mailAttachments } from "./mail-attach.js";
import { recipientRows } from "./mail-recipients.js";
import { currentScreen, setScreen, showNewMailScreen } from "./nav.js";
import { toast } from "./toast.js";
import { showFailure } from "./error-card.js";
import { show } from "./view.js";

const recipients = recipientRows("new-mail");
let attachments: ReturnType<typeof mailAttachments>;
let account = "";
let sending = false;
// Bumped by every open and every leave: a send that ends after that sees the number has moved on and leaves the screen alone.
let openCount = 0;

const fromSelect = () => $<HTMLSelectElement>("new-mail-from-select");
const subject = () => $<HTMLInputElement>("new-mail-subject");
const body = () => $<HTMLTextAreaElement>("new-mail-body");

function syncSend() {
  $<HTMLButtonElement>("new-mail-send").disabled = sending || body().value.trim() === "";
  attachments.setBusy(sending);
  // A change of the text by hand makes the way back of Claude Code's writes unusable (M-11).
  refreshUndo();
}

function drawFrom(accounts: string[]) {
  const choose = accounts.length > 1;
  fromSelect().hidden = !choose;
  $("new-mail-from-text").hidden = choose;
  $("new-mail-from-text").textContent = account;
  fromSelect().replaceChildren(...accounts.map((a) => tag("option", "", a)));
  fromSelect().value = account;
}

async function openCompose() {
  let accounts: string[];
  try {
    accounts = [...inboxAccounts(), ...(await invoke("icloud_accounts")).map((a) => a.address)];
  } catch (e) {
    return showFailure("mail-compose", e);
  }
  if (accounts.length === 0) return;
  openCount++;
  clearUndo(side);
  account = accounts[0];
  drawFrom(accounts);
  subject().value = "";
  body().value = "";
  attachments.clear();
  recipients.reset([], []);
  syncSend();
  if (hasMainNav()) showNewMailScreen();
  else showMailView("new-mail");
  $("new-mail-to-input").focus();
}

function clearCompose() {
  openCount++;
  attachments.clear();
  clearUndo(side);
}

function leave() {
  clearCompose();
  if (hasMainNav()) setScreen("mail");
  else showMailView(hasNoAccount() ? "login" : "list");
}

async function send() {
  if (sending) return;
  recipients.commitAll();
  const seq = openCount;
  const sender = account;
  const files = attachments.files();
  sending = true;
  syncSend();
  try {
    const done = await invoke("send_mail", {
      account: sender,
      mail: {
        to: recipients.mailboxes("to"),
        cc: recipients.mailboxes("cc"),
        bcc: recipients.mailboxes("bcc"),
        subject: subject().value,
        body: body().value,
        ...(files.length > 0 ? { attachments: files } : {}),
      },
    });
    // The text stays when the account must log in again.
    if (done === null) return applySync(sender, { kind: "needsLogin" });
    toast("送信しました");
    if (seq === openCount && !$("mail-screen").hidden && !$("new-mail").hidden) {
      if (!hasMainNav() || currentScreen() === "new-mail") leave();
      else {
        clearCompose();
        show("list");
      }
    }
  } catch (e) {
    showFailure("mail-compose", e);
  } finally {
    sending = false;
    syncSend();
  }
}

const side: DraftSide = {
  undoId: "new-mail-undo",
  rootId: "new-mail",
  isOpen: () => !$("mail-screen").hidden && !$("new-mail").hidden,
  read: () => ({
    to: recipients.mailboxes("to").join(", "),
    cc: recipients.mailboxes("cc").join(", "),
    bcc: recipients.mailboxes("bcc").join(", "),
    subject: subject().value,
    body: body().value,
  }),
  settle: () => recipients.commitAll(),
  busy: () => sending,
  async write(texts) {
    for (const kind of ["to", "cc", "bcc"] as const) if (texts[kind] !== undefined) recipients.set(kind, texts[kind]);
    if (texts.subject !== undefined) subject().value = texts.subject;
    if (texts.body !== undefined) body().value = texts.body;
    syncSend();
  },
};

export function initMailCompose() {
  addDraftSide(side);
  initMailClaude();
  setMailKey(() => (!$("mail-screen").hidden && !$("new-mail").hidden ? `new:${openCount}` : null));
  recipients.init();
  attachments = mailAttachments($("new-mail"), $("new-mail-attach"), $<HTMLButtonElement>("new-mail-attach-open"), "mail-compose", () => account);
  $("mail-compose").onclick = openCompose;
  $("new-mail-back").onclick = leave;
  $("new-mail-discard").onclick = leave;
  fromSelect().onchange = () => {
    account = fromSelect().value;
  };
  body().oninput = syncSend;
  $("new-mail-send").onclick = send;
}
