import type { MessageDetail } from "./bindings/MessageDetail";
import { queryAll } from "./mail-frame.js";
import { urlsIn } from "./url-text.js";

// It lives in TS because it needs DOMParser (Rust has no HTML parser). No script runs and nothing is fetched while parsing: the document has no browsing context. A line break is put before and after a block (after a <br>) and a space after a cell, so text next to a block or a cell is not joined.
const BLOCKS = "p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote, ul, ol, table, pre, hr, section, article";

const HIDDEN =
  'script, style, noscript, [hidden], [style*="display:none" i], [style*="display: none" i], [style*="visibility:hidden" i], [style*="visibility: hidden" i]';

export const mailText = (m: MessageDetail) => (m.html ? htmlText(m.body) : m.body);

// With `showHrefs`, a link to an http(s) URL whose text is not that URL gets " (URL)" after it, so the destination is seen and `linkify` can make it a link (the calendar's description; the mail summary leaves it off).
export function htmlText(html: string, showHrefs = false) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const e of queryAll(doc, HIDDEN)) Element.prototype.remove.call(e);
  for (const e of queryAll(doc, BLOCKS)) {
    Element.prototype.before.call(e, "\n");
    Element.prototype.after.call(e, "\n");
  }
  for (const e of queryAll(doc, "br")) Element.prototype.after.call(e, "\n");
  for (const e of queryAll(doc, "td, th")) Element.prototype.after.call(e, " ");
  if (showHrefs) {
    for (const a of queryAll<HTMLAnchorElement>(doc, "a[href]")) {
      const raw = a.getAttribute("href") ?? "";
      const text = a.textContent ?? "";
      if (/^https?:\/\//i.test(raw) && !text.includes(raw) && !text.includes(a.href)) Element.prototype.after.call(a, ` (${a.href})`);
    }
  }
  return (queryAll<HTMLElement>(doc, "body")[0]?.textContent ?? "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// A click navigates this page, which Rust's on_navigation cancels and opens in the default browser.
export function linkify(text: string) {
  const nodes: (string | HTMLAnchorElement)[] = [];
  let last = 0;
  for (const { index, url } of urlsIn(text)) {
    nodes.push(text.slice(last, index));
    const a = document.createElement("a");
    a.href = url;
    a.textContent = url;
    nodes.push(a);
    last = index + url.length;
  }
  nodes.push(text.slice(last));
  return nodes;
}
