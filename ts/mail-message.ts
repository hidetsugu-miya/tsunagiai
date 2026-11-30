// Shared mail message rendering and Todo creation helpers for the main mail pane (`ts/thread.ts`) and mail popout windows (`ts/mail-window.ts`).
import type { MessageDetail } from "./bindings/MessageDetail";
import { span, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { avatarColor, formatDate, formatDetailDate, initials, unescapeHtml } from "./format.js";
import { PERSON_SVG, RETURN_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { autoFit, fitAfterImages, linkTextUrls, plainBody, routeLinks, withBodyCsp } from "./mail-frame.js";
import { externalImages, offerImages, showCidImages, type ThreadCtx } from "./mail-images.js";
import { openReply } from "./mail-reply.js";
import { linkify } from "./mail-text.js";
import { toast } from "./toast.js";

// The thread shown in the detail view and its list row (null for a thread opened from Todo or in a popout window).
export interface OpenThread {
  id: string;
  account: string;
  li: HTMLLIElement | null;
  messages: MessageDetail[];
  subject: string;
}

// The header of an open message: avatar, sender, recipients and date. A div, so the address can be selected;
// when the message can be folded it acts as a button (`renderMessage` adds the click).
// `replyable` puts the button that shows the reply field (M-10) at the right of the date.
function openHead(m: MessageDetail, foldable: boolean, replyable: boolean) {
  const head = document.createElement("div");
  head.className = "msg-head";
  if (foldable) {
    head.setAttribute("role", "button");
    head.tabIndex = 0;
  }
  const avatar = span("msg-avatar", "");
  avatar.innerHTML = PERSON_SVG;
  const who = span("who", "");
  who.append(span("name", m.fromName || m.fromAddress));
  if (m.fromName) who.append(" ", span("addr", `<${m.fromAddress}>`));
  if (m.toLabel) who.append(span("to", m.toLabel));
  const when = span("when", formatDetailDate(m.dateMs));
  if (!replyable) {
    head.append(avatar, who, when);
    return head;
  }
  const reply = document.createElement("button");
  reply.id = "mail-reply-open";
  reply.className = "icon-btn msg-reply";
  reply.type = "button";
  reply.setAttribute("aria-label", "返信");
  reply.innerHTML = RETURN_SVG;
  // The button is inside the head that folds the message: neither its click nor Enter and Space may reach it.
  reply.onclick = (e) => {
    e.stopPropagation();
    openReply();
  };
  reply.onkeydown = (e) => e.stopPropagation();
  const side = span("msg-side", "");
  side.append(when, reply);
  head.append(avatar, who, side);
  return head;
}

// The one line an earlier message of a thread is folded to: small avatar, sender, snippet and date.
function foldedHead(m: MessageDetail) {
  const name = m.fromName || m.fromAddress;
  const head = document.createElement("button");
  head.className = "msg-head folded";
  const avatar = span("avatar", initials(name));
  avatar.style.background = avatarColor(name);
  const snip = span("snip", "");
  snip.append(span("name", name), ` ${unescapeHtml(m.snippet)}`);
  head.append(avatar, snip, span("when", formatDate(m.dateMs)));
  return head;
}

// `ctx` is the open thread's.
// `folded` starts the message as one line; the head toggles it. A thread's only message has no toggle.
// `replyable` is the message the reply goes to: its head has the reply button.
export function renderMessage(m: MessageDetail, ctx: ThreadCtx, folded: boolean, foldable: boolean, replyable: boolean) {
  const article = document.createElement("article");
  const open = openHead(m, foldable, replyable);
  const body = document.createElement("div");
  body.className = "msg-body";
  article.append(open, body);
  // A folded message is built when it is first opened, so its images are not fetched while it is out of sight.
  const build = () => {
    if (m.html) {
      // No allow-scripts: scripts do not run. allow-same-origin only lets this page read the document's height and rewrite its links.
      // allow-top-navigation-by-user-activation lets a click on a link navigate the top window, and only a click; Rust's on_navigation
      // always cancels that and opens the browser (see `routeLinks`).
      // Invariant: never add allow-scripts, allow-popups, allow-forms or allow-top-navigation, and never widen the sandbox beyond these two.
      // With the page's origin shared, the missing allow-scripts (backed by the CSP's script-src 'self') is the only guard.
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-same-origin allow-top-navigation-by-user-activation");
      frame.srcdoc = withBodyCsp(plainBody(m.body));
      autoFit(frame, (doc) => {
        linkTextUrls(doc);
        routeLinks(doc);
        ctx.cids.then((byMessage) => {
          if (ctx.stale()) return;
          if (!byMessage[m.id]) return;
          showCidImages(doc, byMessage[m.id]);
          fitAfterImages(frame);
        });
        const urls = externalImages(doc);
        if (urls.length) offerImages(m, frame, urls, ctx);
      });
      body.append(frame);
    } else {
      const text = document.createElement("div");
      text.className = "plain";
      text.append(...linkify(m.body));
      body.append(text);
    }
  };
  if (foldable) {
    const line = foldedHead(m);
    article.prepend(line);
    open.setAttribute("aria-expanded", "true");
    line.setAttribute("aria-expanded", "false");
    // A frame folded after it was fitted is 0 wide when the message reopens; `frameObserver` fits it again.
    const fold = (folded: boolean) => {
      article.classList.toggle("folded", folded);
      line.hidden = !folded;
      open.hidden = folded;
      body.hidden = folded;
      if (!folded && !body.firstChild) build();
    };
    // The head that was clicked goes away, so the focus moves to its counterpart.
    line.onclick = () => {
      fold(false);
      open.focus();
    };
    // Dragging over the address to copy it ends in a click; it must not fold the message.
    open.onclick = () => {
      if (getSelection()!.toString()) return;
      fold(true);
      line.focus();
    };
    open.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      fold(true);
      line.focus();
    };
    fold(folded);
  } else {
    build();
  }
  return article;
}

// What the detail view holds until the thread arrives: the sender the list row has (none for a thread opened from Todo or a popout window),
// and in the body's place a note and gray lines. The body is returned, so a failure can take its place.
export function loadingMessage(fromName = "", fromAddress = "") {
  const article = document.createElement("article");
  const head = document.createElement("div");
  head.className = "msg-head";
  const avatar = span("msg-avatar", "");
  avatar.innerHTML = PERSON_SVG;
  const who = span("who", "");
  if (fromName || fromAddress) {
    who.append(span("name", fromName || fromAddress));
    if (fromName) who.append(" ", span("addr", `<${fromAddress}>`));
  }
  head.append(avatar, who);
  const body = document.createElement("div");
  body.className = "msg-body";
  body.setAttribute("role", "status");
  const note = document.createElement("div");
  note.className = "msg-loading";
  note.append(span("spin", ""), "読み込んでいます…");
  const bars = document.createElement("div");
  bars.className = "msg-bars";
  bars.append(span("", ""), span("", ""), span("", ""));
  body.append(note, bars);
  article.append(head, body);
  return { article, body };
}

// Creates a Todoist task in the inbox that points at the thread, and says so. The button shows a spinner in place of its icon meanwhile.
export async function makeMailTodo(account: string, id: string, subject: string, button: HTMLButtonElement) {
  button.disabled = true;
  const icon = button.innerHTML;
  button.classList.add("busy");
  button.replaceChildren(tag("span", "spin"));
  try {
    const done = await invoke("todoist_task_from_mail", { account, threadId: id, subject });
    if (done === null) return showFailure("todo-add", "Todoist のトークンが無いか無効です。Todo 画面でトークンを保存してください");
    toast(`インボックスに「${subject || "(件名なし)"}」を追加しました`);
  } catch (e) {
    showFailure("todo-add", e);
  } finally {
    button.disabled = false;
    button.classList.remove("busy");
    button.innerHTML = icon;
  }
}
