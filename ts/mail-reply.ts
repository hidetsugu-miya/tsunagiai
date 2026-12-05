import type { ReplyChoices } from "./bindings/ReplyChoices";
import { $ } from "./dom.js";
import { invoke } from "./ipc.js";
import { type AttachmentsSnapshot, mailAttachments } from "./mail-attach.js";
import { type RecipientsSnapshot, recipientRows } from "./mail-recipients.js";
import { createRichEditor } from "./rich-editor.js";
import { showFailure } from "./error-card.js";

type Mode = keyof ReplyChoices;

export interface ReplyTarget {
  id: string;
  account: string;
  subject: string;
}

interface ReplyDraft {
  mode: Mode;
  recipients: RecipientsSnapshot;
  body: string;
  attachments: AttachmentsSnapshot;
}

const NOBODY: ReplyChoices = { one: { to: [], cc: [] }, all: { to: [], cc: [] } };

const drafts = new Map<string, ReplyDraft>();
const keyOf = (t: { account: string; id: string }) => `${t.account}/${t.id}`;

let target: ReplyTarget | null = null;
let choices = NOBODY;
// The thread whose recipients the chips hold (null: the next bind fills them), so that Gmail's answer for the same thread leaves what was typed and edited.
let filled: string | null = null;
// Body waiting for Milkdown to finish loading on restore, if a saved draft is restored before `editor.ready()`.
let pendingBody: string | null = null;
let sending = false;
// Whether the editor was told to wait: it is told only when that changes, because each call redraws its toolbar.
let waiting = false;
// The session the send in flight belongs to: the editor waits only in that session, so a thread opened again after leaving one whose send is still on its way can be written in.
let sendingIn = -1;
// Counts the times the field was reset, so that a send that outlives its thread can tell that the field is another one's now, even for the same thread opened again.
let session = 0;
const recipients = recipientRows("mail-reply");
let attachments: ReturnType<typeof mailAttachments>;
let reload: (target: ReplyTarget) => Promise<void>;
let onNeedsLogin: (account: string) => void = () => {};

const editor = createRichEditor({
  prefix: "mail-reply-body",
  label: "返信の本文",
  arrow: false,
  onChange: syncSend,
  onSubmit: () => void send(),
});

const mode = () => $<HTMLSelectElement>("mail-reply-mode");

function syncSend() {
  $<HTMLButtonElement>("mail-reply-send").disabled = sending || !editor.ready() || editor.blank();
  const wait = sending && sendingIn === session;
  if (wait !== waiting) {
    waiting = wait;
    editor.setBusy(wait);
    attachments.setBusy(wait);
  }
}

function fill(m: Mode) {
  recipients.fill(choices[m].to, choices[m].cc);
}

function clear() {
  pendingBody = null;
  mode().value = "one";
  editor.set("");
  attachments.clear();
  recipients.reset(choices.one.to, choices.one.cc);
  syncSend();
}

export function openReply() {
  $("mail-reply").hidden = false;
  editor.ensure().then(
    () => {
      syncSend();
      if (!$("mail-reply").hidden) editor.focus();
    },
    (e) => showFailure("mail-reply", `エディターを読み込めませんでした: ${e}`),
  );
}

export function saveReplyDraft() {
  if (!target) return;
  const key = keyOf(target);
  if ($("mail-reply").hidden) {
    drafts.delete(key);
    return;
  }
  drafts.set(key, {
    mode: mode().value as Mode,
    recipients: recipients.snapshot(),
    body: editor.ready() ? editor.markdown() : (pendingBody ?? ""),
    attachments: attachments.snapshot(),
  });
}

export function discardReplyDraft(key: string) {
  drafts.delete(key);
}

function discard() {
  if (target) drafts.delete(keyOf(target));
  clear();
  $("mail-reply").hidden = true;
}

export function resetReply() {
  session++;
  target = null;
  choices = NOBODY;
  filled = null;
  clear();
  $("mail-reply").hidden = true;
}

// Drawn again for the same thread (Gmail answered with a change), it keeps the text and the recipients already there.
export function bindReply(thread: ReplyTarget, next: ReplyChoices) {
  target = thread;
  choices = next;
  const key = keyOf(thread);
  if (filled !== key) {
    filled = key;
    const saved = drafts.get(key);
    if (saved) {
      mode().value = saved.mode;
      recipients.restore(saved.recipients);
      attachments.restore(saved.attachments);
      $("mail-reply").hidden = false;
      if (editor.ready()) {
        pendingBody = null;
        editor.set(saved.body);
      } else {
        pendingBody = saved.body;
        const at = session;
        editor.ensure().then(
          () => {
            if (session !== at) return;
            editor.set(saved.body);
            pendingBody = null;
            syncSend();
          },
          (e) => showFailure("mail-reply", `エディターを読み込めませんでした: ${e}`),
        );
      }
    } else {
      clear();
      $("mail-reply").hidden = true;
    }
  }
  syncSend();
}

async function send() {
  const sent = target;
  if (sending || !sent || !editor.ready() || editor.blank()) return;
  const started = session;
  const sentKey = keyOf(sent);
  recipients.commitAll();
  const files = attachments.files();
  sending = true;
  sendingIn = started;
  syncSend();
  try {
    const done = await invoke("send_mail", {
      account: sent.account,
      mail: {
        to: recipients.mailboxes("to"),
        cc: recipients.mailboxes("cc"),
        bcc: recipients.mailboxes("bcc"),
        subject: sent.subject,
        body: editor.markdown(),
        markdown: true,
        replyThreadId: sent.id,
        ...(files.length > 0 ? { attachments: files } : {}),
      },
    });
    // The thread was left while the mail went out: drop its saved draft if sent, and leave the current tab's field alone.
    if (session !== started || target?.id !== sent.id || target.account !== sent.account) {
      if (done !== null) drafts.delete(sentKey);
      return;
    }
    // The text stays when the account must log in again.
    if (done === null) return onNeedsLogin(sent.account);
    filled = null;
    discard();
    await reload(sent);
  } catch (e) {
    showFailure("mail-reply", e);
  } finally {
    sending = false;
    syncSend();
  }
}

export function initReply(reloadThread: (target: ReplyTarget) => Promise<void>, needsLogin: (account: string) => void = () => {}) {
  reload = reloadThread;
  onNeedsLogin = needsLogin;
  mode().onchange = () => fill(mode().value as Mode);
  recipients.init();
  attachments = mailAttachments($("mail-reply"), $("mail-reply-attach"), $<HTMLButtonElement>("mail-reply-attach-open"), "mail-reply", () => target?.account ?? "");
  $("mail-reply-body").append(editor.el);
  $("mail-reply-send").onclick = send;
  $("mail-reply-discard").onclick = discard;
}
