import type { MessageDetail } from "./bindings/MessageDetail";
import { invoke } from "./ipc.js";
import { fitAfterImages, queryAll } from "./mail-frame.js";
import { logError, showFailure } from "./error-card.js";

export interface ThreadCtx {
  cids: Promise<Record<string, Record<string, string>>>;
  froms: string[];
  senders: Promise<Set<string>>;
  stale: () => boolean;
}

// The images are not fetched: the frame's CSP allows data: only.
export const externalImages = (doc: Document) => [
  ...new Set(
    [...queryAll(doc, "img[src]")].map((i) => i.getAttribute("src")!.trim()).filter((s) => /^https:\/\//i.test(s)),
  ),
];

const CID_REF = /cid:[^"')<>\\\s]+/gi;
export function showCidImages(doc: Document, uris: Record<string, string>) {
  const swap = (text: string) => text.replace(CID_REF, (ref) => uris[ref] ?? ref);
  for (const el of queryAll(doc, "[src], [background], [style]")) {
    for (const name of ["src", "background", "style"]) {
      const value = Element.prototype.getAttribute.call(el, name) as string | null;
      if (value === null) continue;
      const swapped = swap(value);
      if (swapped !== value) Element.prototype.setAttribute.call(el, name, swapped);
    }
  }
  for (const style of queryAll(doc, "style")) {
    const swapped = swap(style.textContent!);
    if (swapped !== style.textContent) style.textContent = swapped;
  }
}

const shownImages = new WeakMap<HTMLIFrameElement, Record<string, string>>();

function applyImages(images: Record<string, string>, frame: HTMLIFrameElement): boolean {
  const doc = frame.contentDocument;
  if (!doc) return false;
  let shown = 0;
  for (const img of queryAll<HTMLImageElement>(doc, "img[src]")) {
    const data = images[img.getAttribute("src")!.trim()];
    if (!data) continue;
    // The browser prefers srcset, and a <picture>'s <source>, over src.
    img.removeAttribute("srcset");
    img.closest("picture")?.querySelectorAll("source").forEach((source) => {
      source.remove();
    });
    img.setAttribute("src", data);
    shown++;
  }
  if (!shown) return false;
  fitAfterImages(frame);
  return true;
}

async function showImages(urls: string[], frame: HTMLIFrameElement, ctx: ThreadCtx) {
  const images = await invoke("fetch_images", { urls });
  if (ctx.stale()) return;
  if (!applyImages(images, frame)) throw "画像を取得できませんでした";
  shownImages.set(frame, images);
}

function imagesBar(onClick: () => Promise<void>) {
  const bar = document.createElement("div");
  bar.className = "images-bar";
  const button = document.createElement("button");
  button.className = "text-btn";
  button.textContent = "画像を表示";
  button.onclick = async () => {
    button.disabled = true;
    try {
      await onClick();
      bar.remove();
    } catch (e) {
      button.disabled = false;
      showFailure("mail-images", e);
    }
  };
  bar.append(button);
  return bar;
}

const waiting = new Set<{ m: MessageDetail; frame: HTMLIFrameElement; urls: string[]; bar: HTMLElement }>();

export function resetImageBars() {
  waiting.clear();
}

export async function knownSenders(froms: string[]) {
  if (!froms.length) return new Set<string>();
  try {
    return new Set(await invoke("image_sender_known", { froms }));
  } catch (e) {
    logError("mail-images", e);
    return new Set<string>();
  }
}

// Rust matches by address, so the display name does not matter.
const refreshSenders = (ctx: ThreadCtx) => (ctx.senders = knownSenders(ctx.froms));

// Shows the mail's external images: at once when its sender is remembered and Gmail vouches for the sender (a forged From
// can name a remembered one); otherwise, or when that fetch fails, behind a bar whose button shows them and remembers the sender.
export async function offerImages(m: MessageDetail, frame: HTMLIFrameElement, urls: string[], ctx: ThreadCtx) {
  const cached = shownImages.get(frame);
  if (cached !== undefined) {
    if (!ctx.stale()) applyImages(cached, frame);
    return;
  }
  if (m.authenticated && (await ctx.senders).has(m.from)) {
    try {
      await showImages(urls, frame, ctx);
      return;
    } catch {
    }
  }
  if (ctx.stale() || [...waiting].some((w) => w.frame === frame)) return;
  const bar = imagesBar(async () => {
    await showImages(urls, frame, ctx);
    waiting.delete(entry);
    // The images are shown, so a failure to remember is only reported. The thread's other messages may be from this sender too.
    invoke("remember_image_sender", { from: m.from })
      .then(() => refreshSenders(ctx))
      .then(() => {
        if (ctx.stale()) return;
        [...waiting].forEach((w) => {
          w.bar.remove();
          waiting.delete(w);
          offerImages(w.m, w.frame, w.urls, ctx);
        });
      })
      .catch((e) => showFailure("mail-images", e));
  });
  const entry = { m, frame, urls, bar };
  waiting.add(entry);
  frame.before(bar);
}
