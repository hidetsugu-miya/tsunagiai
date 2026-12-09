// An icon is an https URL on Slack's image hosts; it is fetched by Rust's `slack_fetch_icons` (public hosts, no token, kept on disk) as a data: URI, so the CSP stays as it is.
import type { Reaction } from "./bindings/Reaction";
import { tag } from "./dom.js";
import { avatarColor, initials } from "./format.js";
import { SMILE_PLUS_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { openEmojiPicker, type PickedEmoji } from "./slack-emoji-picker.js";
import { toast } from "./toast.js";

export const slackMs = (ts: string) => Number(ts.split(".")[0]) * 1000;

export const workspaceColor = (team: string) => avatarColor(team);

const icons = new Map<string, string>();
const ICONS_MAX = 500;

function iconOf(url: string) {
  const uri = icons.get(url);
  if (uri !== undefined) {
    icons.delete(url);
    icons.set(url, uri);
  }
  return uri;
}

function keepIcon(url: string, uri: string) {
  icons.delete(url);
  icons.set(url, uri);
  for (const old of icons.keys()) {
    if (icons.size <= ICONS_MAX) break;
    icons.delete(old);
  }
}

// A call asks for at most 50 URLs, so one call stays small (`slack_fetch_icons` takes 200).
const BATCH = 50;
// The fetches run one after the other, so a URL asked for twice is fetched once.
let chain: Promise<void> = Promise.resolve();

function putIcon(node: HTMLElement, uri: string) {
  const img = tag("img", "av-img");
  img.src = uri;
  img.alt = "";
  node.querySelector(".av-text")?.replaceWith(img);
  delete node.dataset.icon;
}

function putEmoji(node: HTMLElement, uri: string) {
  const img = tag("img", "reaction-img");
  img.src = uri;
  img.alt = node.textContent ?? "";
  node.replaceChildren(img);
  delete node.dataset.emojiImage;
}

const emojiWaiting = new Map<string, Set<HTMLElement>>();

const wantedIcons = new Set<string>();
const loading = new Set<string>();

// A drawing that found an icon missing (never fetched, or pushed out of `icons`) asks here, so one made without a `loadIcons` of its own does not leave an initial or a `:name:`.
function requestIcon(url: string) {
  if (wantedIcons.size === 0) {
    queueMicrotask(() => {
      const urls = [...wantedIcons].filter((u) => !loading.has(u));
      wantedIcons.clear();
      if (urls.length) void loadIcons(urls);
    });
  }
  wantedIcons.add(url);
}

export function awaitEmoji(node: HTMLElement, url: string) {
  const uri = iconOf(url);
  if (uri) return putEmoji(node, uri);
  requestIcon(url);
  const nodes = emojiWaiting.get(url) ?? new Set<HTMLElement>();
  nodes.add(node);
  emojiWaiting.set(url, nodes);
}

function paintEmoji(url: string) {
  const nodes = emojiWaiting.get(url);
  if (!nodes) return;
  const uri = iconOf(url);
  for (const node of nodes) {
    if (uri) putEmoji(node, uri);
    else if (!node.isConnected) nodes.delete(node);
  }
  if (uri || nodes.size === 0) emojiWaiting.delete(url);
}

export function paintIcons() {
  for (const node of document.querySelectorAll<HTMLElement>("[data-icon]")) {
    const uri = iconOf(node.dataset.icon!);
    if (uri) putIcon(node, uri);
  }
}

export function loadIcons(urls: (string | null)[]) {
  const wanted = [...new Set(urls.filter((u): u is string => !!u && u.startsWith("https://")))];
  for (const u of wanted) loading.add(u);
  chain = chain.then(async () => {
    const missing = wanted.filter((u) => !icons.has(u));
    for (let i = 0; i < missing.length; i += BATCH) {
      try {
        const got = await invoke("slack_fetch_icons", { urls: missing.slice(i, i + BATCH) });
        for (const [url, uri] of Object.entries(got)) keepIcon(url, uri);
      } catch {
      }
    }
    for (const u of wanted) loading.delete(u);
    paintIcons();
    for (const url of wanted) paintEmoji(url);
  });
  return chain;
}

export function decorateAvatar(node: HTMLElement, name: string, iconUrl: string | null) {
  node.style.background = avatarColor(name);
  node.replaceChildren(tag("span", "av-text", initials(name)));
  if (!iconUrl) return node;
  // An icon already fetched goes on the node itself, which may not be in the page yet (`paintIcons` looks only in the page); the others wait for `loadIcons`.
  const uri = iconOf(iconUrl);
  if (uri) putIcon(node, uri);
  else {
    node.dataset.icon = iconUrl;
    requestIcon(iconUrl);
  }
  return node;
}

export const reactionImages = (messages: { reactions: Reaction[] }[]) => messages.flatMap((m) => m.reactions.map((r) => r.image));

export type ReactionTarget = { teamId: string; channel: string };

// The reactions whose press is on its way, by workspace, conversation, message and name: a second press waits for the first, even on a node drawn again meanwhile.
const reacting = new Set<string>();

const reactKey = (target: ReactionTarget, ts: string, name: string) => `${target.teamId}/${target.channel}/${ts}/${name}`;

type ReactionChange = { name: string; add: boolean; changed: boolean; picked?: PickedEmoji };

type Reacted = { ts: string; reactions: Reaction[] };

// `false` is "it was so already", which moves the color and not the count.
function applyChange(m: Reacted, c: ReactionChange) {
  const r = m.reactions.find((x) => x.name === c.name);
  if (r) {
    // A copy read again while the press was on its way may hold the change already (Slack had taken it): it is not counted twice.
    if (r.mine === c.add) return;
    r.mine = c.add;
    if (c.changed) r.count += c.add ? 1 : -1;
    if (r.count <= 0) m.reactions = m.reactions.filter((x) => x !== r);
  } else if (c.picked) m.reactions.push({ emoji: c.picked.emoji, count: 1, name: c.name, image: c.picked.image, mine: true });
}

const changeListeners: ((target: ReactionTarget, ts: string, change: ReactionChange, done: Reacted) => void)[] = [];

export const onReactionChange = (listener: (typeof changeListeners)[number]) => void changeListeners.push(listener);

export function applyReactionChange(messages: Reacted[], ts: string, change: ReactionChange, done: Reacted) {
  const m = messages.find((x) => x.ts === ts);
  if (m && m !== done) applyChange(m, change);
}

// The message each drawn box shows, so that a box drawn again for a message read again (a new object) shows that one.
const boxMessages = new WeakMap<HTMLElement, Reacted>();

// Drawn again in place of `box`, so that the scroll position stays.
// Only a success changes the reactions (the other copies of the message too); a failure leaves them.
async function pressReaction(m: Reacted, target: ReactionTarget, name: string, box: HTMLElement, picked?: PickedEmoji) {
  const key = reactKey(target, m.ts, name);
  if ((!picked && !m.reactions.some((x) => x.name === name)) || reacting.has(key)) return;
  const add = picked ? true : !m.reactions.find((x) => x.name === name)!.mine;
  // A disabled button gives up the focus, so ask now whether the keyboard is in this box.
  const focused = box.contains(document.activeElement);
  reacting.add(key);
  box.querySelector<HTMLButtonElement>(`[data-name="${CSS.escape(name)}"]`)?.setAttribute("disabled", "");
  try {
    const changed = await invoke("slack_react", { ...target, ts: m.ts, name, add });
    // Only an add counts for the "よく使う" of the picker (S-25); a failed note is Rust's to log.
    if (add) invoke("slack_emoji_used", { teamId: target.teamId, name }).catch(() => {});
    const change = { name, add, changed, picked };
    applyChange(m, change);
    for (const listener of changeListeners) listener(target, m.ts, change, m);
  } catch (e) {
    toast(`リアクションを変えられませんでした: ${e}`);
  } finally {
    reacting.delete(key);
  }
  // The box may have been drawn again while the press was on its way (the thread read again): find it by the message, and draw the message that box shows.
  const live = box.isConnected ? box : document.querySelector<HTMLElement>(`.reactions[data-key="${CSS.escape(reactKey(target, m.ts, ""))}"]`);
  if (!live) return;
  const next = reactionsNode(boxMessages.get(live) ?? m, target);
  live.replaceWith(next);
  // The image of a picked custom emoji is here already when the picker showed it (it fetched the cells in view); this asks for it otherwise.
  if (picked?.image) void loadIcons([picked.image]);
  if (focused) next.querySelector<HTMLElement>(`[data-name="${CSS.escape(name)}"]`)?.focus({ preventScroll: true });
}

// The "add a reaction" button, made once: the icon's markup is parsed once, and each box gets a copy.
let addButtonNode: HTMLButtonElement | null = null;
function addButton() {
  if (!addButtonNode) {
    addButtonNode = tag("button", "reaction-add");
    addButtonNode.type = "button";
    addButtonNode.setAttribute("aria-label", "リアクションを追加");
    addButtonNode.setAttribute("aria-haspopup", "dialog");
    addButtonNode.innerHTML = SMILE_PLUS_SVG;
  }
  return addButtonNode;
}

export function reactionsNode(m: Reacted, target: ReactionTarget) {
  const box = tag("div", m.reactions.length ? "reactions" : "reactions empty");
  box.dataset.key = reactKey(target, m.ts, "");
  boxMessages.set(box, m);
  for (const r of m.reactions) {
    const chip = tag("button", r.mine ? "reaction mine" : "reaction");
    chip.type = "button";
    chip.dataset.name = r.name;
    chip.setAttribute("aria-pressed", String(r.mine));
    chip.disabled = reacting.has(reactKey(target, m.ts, r.name));
    chip.onclick = () => void pressReaction(m, target, r.name, box);
    const emoji = tag("span", "reaction-emoji", r.emoji);
    if (r.image) {
      // The image is here already, or it comes with the next `loadIcons`; the CSS draws the waiting slot grey.
      emoji.dataset.emojiImage = r.image;
      awaitEmoji(emoji, r.image);
    }
    chip.append(emoji, tag("span", "reaction-count", String(r.count)));
    box.append(chip);
  }
  const add = addButton().cloneNode(true) as HTMLButtonElement;
  add.onclick = () =>
    openEmojiPicker(add, target.teamId, {
      loadImages: (images) => {
        for (const { node, url } of images) awaitEmoji(node, url);
        return loadIcons(images.map((i) => i.url));
      },
      onPick: (picked) => void pressReaction(m, target, picked.name, box, picked),
    });
  box.append(add);
  return box;
}
