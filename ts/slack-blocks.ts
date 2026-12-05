// Rust decides what is drawn and which addresses may be opened or fetched. Every text is put in as text, never as markup (S-11).
// An image is drawn only after the user asked for the images of its message.
import type { RichBlock } from "./bindings/RichBlock";
import type { ThreadAttachment } from "./bindings/ThreadAttachment";
import type { ThreadBlock } from "./bindings/ThreadBlock";
import type { ThreadButton } from "./bindings/ThreadButton";
import type { ThreadImage } from "./bindings/ThreadImage";
import { tag } from "./dom.js";
import { OPEN_SVG } from "./icons.js";
import { linkify } from "./mail-text.js";
import { richNodes } from "./slack-rich.js";

export interface ImageContext {
  shown: boolean;
  uris: ReadonlyMap<string, string>;
}

function linked<K extends "p" | "h3" | "b">(name: K, className: string, text: string) {
  const el = tag(name, className);
  el.append(...linkify(text));
  return el;
}

const paragraph = (text: string, className = "st-text") => linked("p", className, text);

// A button is a link, because Rust's navigation hook opens it in the default browser.
function buttonNode(b: ThreadButton) {
  const link = tag("a", "text-btn", b.text);
  link.href = b.url;
  link.title = link.href;
  return link;
}

// A part the app cannot press (a button with no address, a menu) works only in Slack, so this link opens the message there.
export function slackLinkNode(url: string) {
  const row = tag("div", "st-acts");
  const link = tag("a", "text-btn", "Slack で操作する");
  link.href = url;
  link.title = link.href;
  link.insertAdjacentHTML("beforeend", OPEN_SVG);
  row.append(link);
  return row;
}

function imageNode(img: ThreadImage, ctx: ImageContext, className: string) {
  const uri = img.url && ctx.shown ? ctx.uris.get(img.url) : undefined;
  if (uri) {
    const el = tag("img", className);
    el.src = uri;
    el.alt = img.alt;
    return el;
  }
  if (img.url && !ctx.shown) return null;
  return img.alt ? tag("span", "st-alt", img.alt) : null;
}

function blockNode(b: ThreadBlock, ctx: ImageContext): Node | null {
  switch (b.type) {
    case "header":
      return linked("h3", "st-bh", b.text);
    case "section": {
      const box = tag("div", "st-sec");
      const main = tag("div", "st-sec-main");
      if (b.text) main.append(...richNodes(b.text));
      if (b.fields.length) {
        const fields = tag("div", "st-fields");
        for (const f of b.fields) {
          const field = tag("div", "st-field");
          field.append(...richNodes(f));
          fields.append(field);
        }
        main.append(fields);
      }
      box.append(main);
      const accessory = b.accessory && (b.accessory.type === "button" ? buttonNode(b.accessory) : imageNode(b.accessory, ctx, "st-acc-img"));
      if (accessory) box.append(accessory);
      return box;
    }
    case "context": {
      const row = tag("div", "st-ctx");
      for (const e of b.elements) {
        if (e.type === "text") {
          const item = tag("div", "st-ctx-item");
          item.append(...richNodes(e.text, "st-ctx-t"));
          row.append(item);
        } else {
          const image = imageNode(e, ctx, "st-ctx-img");
          if (image) row.append(image);
        }
      }
      return row;
    }
    case "divider":
      return tag("hr", "st-hr");
    case "image": {
      const box = tag("div", "st-bimg");
      if (b.title) box.append(paragraph(b.title));
      const image = imageNode(b.image, ctx, "st-img");
      if (image) box.append(image);
      return box.childNodes.length ? box : null;
    }
    case "actions": {
      const row = tag("div", "st-acts");
      row.append(...b.buttons.map(buttonNode));
      return row;
    }
  }
}

export function blocksNode(blocks: ThreadBlock[], ctx: ImageContext) {
  const box = tag("div", "st-blocks");
  for (const b of blocks) {
    const node = blockNode(b, ctx);
    if (node) box.append(node);
  }
  return box;
}

function foldedNodes(full: RichBlock[], short: RichBlock[]): Node[] {
  const shortNodes = richNodes(short);
  const more = tag("button", "text-btn st-more", "もっと表示する");
  more.type = "button";
  more.onclick = () => {
    more.replaceWith(...richNodes(full));
    for (const node of shortNodes) node.remove();
  };
  return [...shortNodes, more];
}

export function attachmentNode(a: ThreadAttachment, ctx: ImageContext) {
  const box = tag("div", "st-att");
  // Rust passes a hex color only.
  if (a.color) box.style.setProperty("--att", a.color);
  if (a.pretext) box.append(...richNodes(a.pretext));
  if (a.authorName) box.append(paragraph(a.authorName, "st-att-author"));
  if (a.title) {
    if (a.titleLink) {
      const link = tag("a", "st-att-title", a.title);
      link.href = a.titleLink;
      link.title = link.href;
      box.append(link);
    } else box.append(paragraph(a.title, "st-att-title"));
  }
  if (a.text) box.append(...(a.textShort ? foldedNodes(a.text, a.textShort) : richNodes(a.text)));
  if (a.fields.length) {
    const fields = tag("div", "st-fields");
    for (const f of a.fields) {
      const field = tag("div", "st-field");
      if (f.title) field.append(linked("b", "", f.title));
      field.append(...richNodes(f.value));
      fields.append(field);
    }
    box.append(fields);
  }
  for (const node of [a.thumb && imageNode(a.thumb, ctx, "st-acc-img"), a.image && imageNode(a.image, ctx, "st-img")]) if (node) box.append(node);
  if (a.blocks.length) box.append(blocksNode(a.blocks, ctx));
  if (a.actions.length) {
    const row = tag("div", "st-acts");
    row.append(...a.actions.map(buttonNode));
    box.append(row);
  }
  if (a.footer) box.append(paragraph(a.footer, "st-att-foot"));
  if (a.fallback) box.append(paragraph(a.fallback));
  return box;
}
