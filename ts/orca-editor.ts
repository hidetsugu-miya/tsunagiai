import { tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { CHEVRON_SVG, CODE_SVG, EDIT_SVG, EYE_SVG, LOCK_SVG, RELOAD_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import type { DefinitionQuery } from "./orca-definition.js";
import { loadCodeMirror, loadMilkdown, loadPele } from "./vendor-load.js";

type Save = "idle" | "pending" | "saving" | "saved" | "changed" | "missing" | "not-utf8" | "error";

const SAVE_LABELS: Record<Save, string> = {
  idle: "",
  pending: "保存待ち",
  saving: "保存中",
  saved: "保存しました",
  changed: "ディスクのファイルが変わっています",
  missing: "ファイルが見つかりません",
  "not-utf8": "ディスクのファイルが UTF-8 ではなくなっています",
  error: "保存できません",
};

type Mode = "rich" | "source" | "preview";

interface EditorFile {
  id: string;
  target: string | null;
  project: string;
  path: string;
  relative: string;
  outside: boolean;
  language: string;
  server: string | null;
  link: HTMLElement;
  hover: { x: number; y: number } | null;
  linkTimer: number | null;
  linkSeq: number;
  linkBox: DOMRect | null;
  known: Map<string, boolean>;
  knownEdits: number;
  jump: { line: number; character: number } | null;
  signature: string;
  crlf: boolean;
  read: "loading" | "ready" | "failed";
  save: Save;
  dirty: boolean;
  blocked: boolean;
  timer: number | null;
  writing: Promise<void> | null;
  // The file is being moved (A-18): nothing is saved until the move is over, so that no save goes to the place it leaves.
  held: boolean;
  rereading: boolean;
  again: boolean;
  placed: boolean;
  out: boolean;
  wantFocus: boolean;
  markdown: boolean;
  mode: Mode;
  modes: HTMLElement;
  sourceButton: HTMLButtonElement;
  richButton: HTMLButtonElement;
  html: boolean;
  image: boolean;
  picture: HTMLElement;
  previewButton: HTMLButtonElement;
  reloadButton: HTMLButtonElement;
  preview: HTMLElement;
  previewTurn: number;
  previewFrame: HTMLIFrameElement | null;
  replyTerminal: string | null;
  replyPending: boolean;
  cancelReplyConfirm: (() => void) | null;
  body: HTMLElement;
  rich: HTMLElement;
  view: MilkdownView | null;
  richTurn: number;
  richBase: string;
  richBefore: string;
  richPending: boolean;
  richTimer: number | null;
  richSync: Promise<void> | null;
  richFirst: boolean;
  el: HTMLElement;
  cm: CodeMirrorEditor | null;
  edits: number;
  richBand: HTMLElement;
  richFrame: number | null;
  state: HTMLElement;
  where: HTMLElement;
}

const RICH_WAIT_MS = 200;
const LINK_WAIT_MS = 150;

// Rust decides the same (`image_mime`).
const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;

const files = new Map<string, EditorFile>();
let lastId = 0;
let autosaveMs = 1000;
let changed: () => void = () => {};
let fail: (e: unknown) => void = () => {};
let definition: (query: DefinitionQuery) => void = () => {};
let serve: (target: string | null, project: string, path: string, server: string) => void = () => {};
let mayAsk: (target: string | null, path: string, server: string) => boolean = () => true;
let closePreviewTab: (id: string) => void = () => {};

export const nameOf = (relative: string) => relative.slice(relative.lastIndexOf("/") + 1);

export function setAutosaveMs(ms: number) {
  autosaveMs = ms;
}

// Lines end with \n; CRLF is Rust's (`crlf`).
const textOf = (f: EditorFile) => f.cm?.text() ?? "";

const canSave = (f: EditorFile) => !f.outside && f.read === "ready" && f.dirty && !f.blocked && !f.held && f.save !== "error";

function setSave(f: EditorFile, save: Save) {
  f.save = save;
  f.state.textContent = SAVE_LABELS[save];
  f.state.dataset.state = save;
}

const RICH_BLOCKS = "p, h1, h2, h3, h4, h5, h6, pre, th, td";

// Once for the calls that come before the next frame (a key and the change of the selection that it makes ask for it together).
function placeRichBand(f: EditorFile) {
  if (f.richFrame !== null) return;
  f.richFrame = requestAnimationFrame(() => {
    f.richFrame = null;
    putRichBand(f);
  });
}

function putRichBand(f: EditorFile) {
  const pm = f.rich.querySelector<HTMLElement>(".ProseMirror");
  const selection = getSelection();
  const node = selection?.anchorNode ?? null;
  const at = node instanceof Element ? node : (node?.parentElement ?? null);
  const block = pm && selection?.isCollapsed && at && pm.contains(document.activeElement) && pm.contains(at) ? at.closest<HTMLElement>(RICH_BLOCKS) : null;
  if (!pm || !block || !pm.contains(block)) {
    f.richBand.hidden = true;
    return;
  }
  const box = block.getBoundingClientRect();
  const host = f.rich.getBoundingClientRect();
  const column = pm.getBoundingClientRect();
  f.richBand.style.top = `${box.top - host.top + f.rich.scrollTop}px`;
  f.richBand.style.left = `${column.left - host.left + f.rich.scrollLeft}px`;
  f.richBand.style.width = `${column.width}px`;
  f.richBand.style.height = `${box.height}px`;
  f.richBand.hidden = false;
}

function placeRichBands() {
  const active = document.activeElement;
  for (const f of files.values()) if (f.el.isConnected && (f.el.contains(active) || !f.richBand.hidden)) placeRichBand(f);
}

function clearTimer(f: EditorFile) {
  if (f.timer !== null) clearTimeout(f.timer);
  f.timer = null;
}

function flush(f: EditorFile): Promise<void> {
  clearTimer(f);
  if (f.writing) return f.writing;
  if (!f.richPending && !canSave(f)) return Promise.resolve();
  f.writing = syncRich(f)
    .then(() => (canSave(f) ? write(f) : undefined))
    .finally(() => {
      f.writing = null;
      changed();
    });
  return f.writing;
}

async function write(f: EditorFile) {
  const sent = textOf(f);
  setSave(f, "saving");
  try {
    const saved = await invoke("orca_file_write", { path: f.path, relative: f.relative, content: sent, crlf: f.crlf, signature: f.signature, environment: f.target });
    if (saved.state !== "saved") {
      f.blocked = true;
      setSave(f, saved.state);
      return;
    }
    f.signature = saved.signature;
    if (textOf(f) === sent) {
      f.dirty = false;
      setSave(f, "saved");
    } else {
      schedule(f);
    }
  } catch (e) {
    setSave(f, "error");
    fail(e);
  }
}

function typed(f: EditorFile) {
  if (!f.dirty) {
    f.dirty = true;
    changed();
  }
  schedule(f);
}

function schedule(f: EditorFile) {
  clearTimer(f);
  if (f.blocked) return;
  setSave(f, "pending");
  if (f.held) return;
  f.timer = window.setTimeout(() => void flush(f), autosaveMs);
}

// At most one wait at a time, so the text is put there while the typing goes on.
function richChanged(f: EditorFile) {
  f.richPending = true;
  placeRichBand(f);
  if (f.richTimer === null)
    f.richTimer = window.setTimeout(() => {
      f.richTimer = null;
      void syncRich(f);
    }, RICH_WAIT_MS);
}

function syncRich(f: EditorFile): Promise<void> {
  if (f.richTimer !== null) clearTimeout(f.richTimer);
  f.richTimer = null;
  if (!f.richPending) return f.richSync ?? Promise.resolve();
  f.richSync ??= putRich(f).finally(() => {
    f.richSync = null;
  });
  return f.richSync;
}

async function putRich(f: EditorFile) {
  while (f.richPending && f.view) {
    f.richPending = false;
    const turn = f.richTurn;
    try {
      const patched = await invoke("markdown_patch", { original: f.richBase, before: f.richBefore, after: f.view.markdown() });
      if (turn !== f.richTurn) return;
      if (patched.kind === "conflict") {
        setMode(f, "source");
        fail("リッチビューの編集を元のテキストに反映できません");
        return;
      }
      if (patched.text !== textOf(f)) f.cm?.edit(patched.text);
    } catch (e) {
      if (turn !== f.richTurn) return;
      setMode(f, "source");
      fail(e);
      return;
    }
  }
}

function clearRich(f: EditorFile) {
  f.richTurn++;
  if (f.richTimer !== null) clearTimeout(f.richTimer);
  f.richTimer = null;
  f.richPending = false;
  const view = f.view;
  f.view = null;
  void view?.destroy().catch(() => {});
  f.richBand.hidden = true;
  f.rich.replaceChildren(f.richBand);
}

async function drawRich(f: EditorFile) {
  clearRich(f);
  const turn = f.richTurn;
  const text = textOf(f);
  try {
    const [{ body }] = await Promise.all([invoke("markdown_split", { text }), loadMilkdown()]);
    // Pele is read before the view is drawn, so the diagrams are in it when it is (the scroll that a redraw keeps is not moved by a diagram that comes later).
    if (/^ {0,3}(```|~~~)[ \t]*mermaid\b/m.test(body)) await loadPele().catch(() => {});
    if (turn !== f.richTurn) return;
    const host = tag("div");
    f.rich.append(host);
    const view = await TsunagiaiMilkdown.mount(host, body);
    if (turn !== f.richTurn) {
      void view.destroy().catch(() => {});
      host.remove();
      return;
    }
    f.view = view;
    const before = view.markdown();
    const [again, patched] = await Promise.all([TsunagiaiMilkdown.normalize(before), invoke("markdown_patch", { original: text, before, after: before })]);
    if (turn !== f.richTurn) return;
    const first = f.richFirst;
    f.richFirst = false;
    if (again === before && patched.kind === "patched" && patched.text === text) {
      f.richBase = text;
      f.richBefore = before;
      view.edit(() => richChanged(f));
    } else if (first) {
      setMode(f, "source");
    }
  } catch (e) {
    if (turn !== f.richTurn) return;
    setMode(f, "source");
    fail(e);
  }
}

function clearPreview(f: EditorFile) {
  f.previewTurn++;
  f.previewFrame = null;
  f.cancelReplyConfirm?.();
  f.cancelReplyConfirm = null;
  f.preview.replaceChildren();
}

// The typing that waits is saved first, so the page the server sends is the text of the editor. The address goes only into `src` of the frame and is kept nowhere else.
async function drawPreview(f: EditorFile) {
  const turn = ++f.previewTurn;
  try {
    await flush(f);
    if (turn !== f.previewTurn) return;
    // A save that did not go through keeps the editor on the source (the heading says why), so the owner sees the text that is not on the disk, not a preview of the old file.
    if (f.save === "error" || f.blocked) {
      setMode(f, "source");
      return;
    }
    const address = await invoke("orca_file_preview_url", { path: f.path, relative: f.relative, environment: f.target });
    if (turn !== f.previewTurn) return;
    f.cancelReplyConfirm?.();
    f.cancelReplyConfirm = null;
    const frame = tag("iframe");
    // Opaque origin (`"null"`): isolates each preview iframe from other open preview tabs and prevents cross-frame token theft or `event.source` spoofing (A-45).
    frame.setAttribute("sandbox", "allow-scripts");
    f.previewFrame = frame;
    frame.onload = () => {
      if (f.previewFrame !== frame) return;
      frame.contentWindow?.postMessage({ type: "tsunagiai:ready", canReply: f.replyTerminal !== null }, "*");
    };
    frame.src = address;
    f.preview.replaceChildren(frame);
  } catch (e) {
    if (turn !== f.previewTurn) return;
    setMode(f, "source");
    fail(e);
  }
}

function setMode(f: EditorFile, mode: Mode) {
  f.mode = mode;
  const rich = f.markdown && mode === "rich";
  const preview = f.html && mode === "preview";
  f.modes.hidden = !f.markdown && !f.html;
  f.richButton.hidden = !f.markdown;
  f.previewButton.hidden = !f.html;
  f.reloadButton.hidden = !preview;
  f.sourceButton.setAttribute("aria-pressed", String(!rich && !preview));
  f.richButton.setAttribute("aria-pressed", String(rich));
  f.previewButton.setAttribute("aria-pressed", String(preview));
  f.body.hidden = rich || preview;
  f.rich.hidden = !rich;
  f.preview.hidden = !preview;
  if (preview) void drawPreview(f);
  else clearPreview(f);
  if (rich) void drawRich(f);
  else clearRich(f);
}

function serverOf(f: EditorFile) {
  if (f.server === null) throw new Error("言語サーバーがありません");
  return f.server;
}

async function readOutside(f: EditorFile) {
  const read = await invoke("lsp_read_outside", { environment: f.target, project: f.project, worktree: f.path, server: serverOf(f), path: f.relative });
  return { content: read.text, crlf: false, signature: "", language: read.language };
}

function lookServer(f: EditorFile) {
  void invoke("lsp_server_for", { environment: f.target, project: f.project, language: f.language }).then(
    (server) => {
      if (f.server !== server) hideLink(f);
      f.server = server;
      if (server !== null) serve(f.target, f.project, f.path, server);
    },
    () => {},
  );
}

export function resolveServers(target: string | null, project: string) {
  for (const f of filesOf(target, project)) if (!f.outside && !f.image && f.read === "ready") lookServer(f);
}

async function loadImage(f: EditorFile) {
  const uri = await invoke("orca_file_image", { path: f.path, relative: f.relative, environment: f.target });
  const img = tag("img");
  img.alt = nameOf(f.relative);
  img.src = uri;
  f.picture.replaceChildren(img);
  f.picture.hidden = false;
  f.read = "ready";
}

function foldMarker(open: boolean): HTMLElement {
  const mark = tag("span", open ? "orca-fold open" : "orca-fold");
  mark.innerHTML = CHEVRON_SVG;
  return mark;
}

async function load(f: EditorFile) {
  try {
    if (f.image) {
      await loadImage(f);
      changed();
      return;
    }
    const [text] = await Promise.all([f.outside ? readOutside(f) : invoke("orca_file_read", { path: f.path, relative: f.relative, environment: f.target }), loadCodeMirror()]);
    // A file closed while it was read has no editor made for it: nothing would destroy it.
    if (files.get(f.id) !== f) return;
    f.language = text.language;
    if (f.outside) f.state.textContent = text.language === "ruby" ? "gem" : "";
    f.markdown = text.language === "markdown";
    f.crlf = text.crlf;
    f.signature = text.signature;
    f.cm = TsunagiaiCodeMirror.create(f.body, {
      text: text.content,
      language: text.language,
      readOnly: f.outside,
      label: f.relative,
      marker: foldMarker,
      onChange: () => {
        f.edits++;
        hideLink(f);
        typed(f);
      },
    });
    watchMouse(f, f.cm);
    f.read = "ready";
    setMode(f, f.mode);
    if (!f.outside) lookServer(f);
  } catch (e) {
    f.read = "failed";
    showFailure("orca-editor", e instanceof Error ? e.message : String(e));
    f.body.hidden = true;
  }
  changed();
}

function offsetAt(f: EditorFile, x: number, y: number): number | null {
  return f.cm?.offsetAt(x, y) ?? null;
}

function placeOf(text: string, offset: number) {
  const lineStart = offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
  let line = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < lineStart; i = text.indexOf("\n", i + 1)) line++;
  const end = text.indexOf("\n", offset);
  return { lineStart, line, character: offset - lineStart, lineText: text.slice(lineStart, end === -1 ? undefined : end) };
}

const linkReady = (f: EditorFile) => f.read === "ready" && !f.outside && f.server !== null && !f.body.hidden;

function setCursor(f: EditorFile, cursor: string) {
  const content = f.cm?.dom.querySelector<HTMLElement>(".cm-content");
  if (content) content.style.cursor = cursor;
}

function hideLink(f: EditorFile) {
  f.linkSeq++;
  if (f.linkTimer !== null) {
    clearTimeout(f.linkTimer);
    f.linkTimer = null;
  }
  f.linkBox = null;
  if (!f.link.hidden) {
    f.link.hidden = true;
    setCursor(f, "");
  }
}

function waitLink(f: EditorFile) {
  hideLink(f);
  const at = f.hover;
  if (at === null || !linkReady(f)) return;
  const seq = f.linkSeq;
  f.linkTimer = window.setTimeout(() => {
    f.linkTimer = null;
    void probeLink(f, at.x, at.y, seq);
  }, LINK_WAIT_MS);
}

// The answer is kept by the range of the name until the text changes, so the same name is not asked again; an answer that failed (a server that is not running is one) is not kept.
async function probeLink(f: EditorFile, x: number, y: number, seq: number) {
  const offset = offsetAt(f, x, y);
  const server = f.server;
  // A server that is indexing or stopped can only refuse: nothing is sent to it.
  if (offset === null || server === null || !mayAsk(f.target, f.path, server)) return;
  const text = textOf(f);
  const { lineStart, line, character, lineText } = placeOf(text, offset);
  try {
    const word = await invoke("lsp_word", { line: lineText, character });
    if (word === null || seq !== f.linkSeq) return;
    const start = lineText.lastIndexOf(word, character);
    if (start === -1) return;
    const key = `${line}:${start}:${start + word.length}`;
    if (f.knownEdits !== f.edits) {
      f.known.clear();
      f.knownEdits = f.edits;
    }
    let has = f.known.get(key);
    if (has === undefined) {
      has = await invoke("lsp_definition_exists", { environment: f.target, worktree: f.path, server, relative: f.relative, text, line, character });
      if (seq !== f.linkSeq) return;
      f.known.set(key, has);
    }
    if (has) showLink(f, lineStart + start, lineStart + start + word.length);
  } catch {
  }
}

// The box of the text is where CodeMirror drew it, so the line is under the letters the owner sees.
function showLink(f: EditorFile, from: number, to: number) {
  const box = f.cm?.boxOf(from, to) ?? null;
  if (box === null) return;
  const at = f.body.getBoundingClientRect();
  f.link.style.left = `${box.left - at.left}px`;
  f.link.style.top = `${box.bottom - at.top - 1}px`;
  f.link.style.width = `${box.width}px`;
  f.link.hidden = false;
  f.linkBox = box;
  setCursor(f, "pointer");
}

const hideLinks = () => {
  for (const f of files.values()) hideLink(f);
};

// The character under the mouse, not the caret, is where the definition is asked.
async function askDefinition(f: EditorFile, x: number, y: number) {
  const offset = offsetAt(f, x, y);
  if (offset === null) return;
  const text = textOf(f);
  const { line, character, lineText } = placeOf(text, offset);
  try {
    const word = await invoke("lsp_word", { line: lineText, character });
    if (word === null) return;
    if (f.server !== null) definition({ target: f.target, project: f.project, path: f.path, server: f.server, relative: f.relative, text, line, character, word, tab: f.id });
  } catch (e) {
    fail(e);
  }
}

function flushJump(f: EditorFile) {
  const jump = f.jump;
  if (jump === null || f.read !== "ready" || !f.el.isConnected || f.body.hidden || f.cm === null || f.cm.scrollDOM.clientHeight === 0) return;
  f.jump = null;
  f.cm.goTo(jump.line, jump.character);
}

export function goTo(id: string, line: number, character: number) {
  const f = files.get(id);
  if (f === undefined) return;
  f.jump = { line, character };
  flushJump(f);
}

const canReread = (f: EditorFile) => f.read === "ready" && !f.outside && !f.image && !f.dirty && !f.blocked && !f.held && !f.richPending && f.richSync === null && f.writing === null && f.timer === null && f.save !== "error";

// `again` (a change that the watch of the disk told) makes a read that is on its way be followed by one more, so that a change that came meanwhile is not lost.
async function reread(f: EditorFile, again = false) {
  if (f.rereading) {
    f.again ||= again;
    return;
  }
  if (!canReread(f)) return;
  const relative = f.relative;
  // A save that ends while the read is on its way gives the file another signature: the answer is then older than the disk.
  const signature = f.signature;
  f.rereading = true;
  try {
    const text = await invoke("orca_file_read", { path: f.path, relative, environment: f.target });
    if (files.get(f.id) !== f || f.relative !== relative || !canReread(f) || f.signature !== signature || text.signature === f.signature) return;
    f.signature = text.signature;
    f.crlf = text.crlf;
    if (text.content === textOf(f)) return;
    const richTop = f.rich.scrollTop;
    f.cm?.replace(text.content);
    f.edits++;
    hideLink(f);
    setSave(f, "idle");
    if (f.markdown && f.mode === "rich") {
      void drawRich(f).then(() => {
        f.rich.scrollTop = richTop;
      });
    }
  } catch {
  } finally {
    f.rereading = false;
    if (f.again) {
      f.again = false;
      void reread(f);
    }
  }
}

function create(id: string, target: string | null, project: string, path: string, relative: string, outside: boolean, server: string | null): EditorFile {
  const el = tag("div", "orca-edit");
  el.dataset.file = id;
  const head = tag("div", "orca-edit-head");
  const state = tag("span", "orca-edit-state");
  state.setAttribute("role", "status");
  const sourceButton = tag("button", "icon-btn orca-edit-mode");
  sourceButton.type = "button";
  sourceButton.setAttribute("aria-label", "ソース");
  sourceButton.innerHTML = CODE_SVG;
  const richButton = tag("button", "icon-btn orca-edit-mode");
  richButton.type = "button";
  richButton.setAttribute("aria-label", "リッチ");
  richButton.innerHTML = EDIT_SVG;
  const previewButton = tag("button", "icon-btn orca-edit-mode");
  previewButton.type = "button";
  previewButton.setAttribute("aria-label", "プレビュー");
  previewButton.innerHTML = EYE_SVG;
  const reloadButton = tag("button", "icon-btn orca-edit-mode");
  reloadButton.type = "button";
  reloadButton.setAttribute("aria-label", "再読み込み");
  reloadButton.innerHTML = RELOAD_SVG;
  reloadButton.hidden = true;
  const modes = tag("span", "orca-edit-modes");
  modes.hidden = true;
  modes.append(sourceButton, richButton, previewButton, reloadButton);
  const where = tag("span", "orca-edit-path", relative);
  if (outside) {
    const lock = tag("span", "orca-edit-lock");
    lock.setAttribute("role", "img");
    lock.setAttribute("aria-label", "読み取り専用");
    lock.innerHTML = LOCK_SVG;
    head.append(lock);
    state.dataset.state = "outside";
  }
  head.append(where, state, modes);
  const link = tag("div", "orca-edit-link");
  link.hidden = true;
  const body = tag("div", "orca-edit-body");
  body.append(link);
  const rich = tag("div", "orca-edit-rich");
  rich.hidden = true;
  const richBand = tag("div", "orca-edit-rich-band");
  richBand.hidden = true;
  rich.append(richBand);
  const preview = tag("div", "orca-edit-preview");
  preview.hidden = true;
  const picture = tag("div", "orca-edit-picture");
  picture.hidden = true;
  el.append(head, body, rich, preview, picture);
  const html = !outside && /\.html$/i.test(nameOf(relative));
  const image = !outside && IMAGE_NAME.test(nameOf(relative));
  body.hidden = image;
  const f: EditorFile = { id, target, project, path, relative, outside, language: "", server, jump: null, signature: "", crlf: false, read: "loading", save: "idle", dirty: false, blocked: false, timer: null, writing: null, held: false, rereading: false, again: false, placed: false, out: false, wantFocus: true, richBand, richFrame: null, markdown: false, mode: html ? "preview" : "rich", modes, sourceButton, richButton, html, image, picture, previewButton, reloadButton, preview, previewTurn: 0, previewFrame: null, replyTerminal: null, replyPending: false, cancelReplyConfirm: null, body, rich, view: null, richTurn: 0, richBase: "", richBefore: "", richPending: false, richTimer: null, richSync: null, richFirst: true, el, cm: null, edits: 0, state, where, link, hover: null, linkTimer: null, linkSeq: 0, linkBox: null, known: new Map(), knownEdits: 0 };
  rich.addEventListener("focusin", () => placeRichBand(f));
  rich.addEventListener("focusout", () => placeRichBand(f));
  sourceButton.onclick = async () => {
    if (f.mode === "source") return;
    // The edit of the rich view is in the textarea before the source is shown.
    await syncRich(f);
    setMode(f, "source");
    f.wantFocus = false;
    f.cm?.focus();
  };
  richButton.onclick = () => {
    if (f.mode !== "rich") setMode(f, "rich");
  };
  previewButton.onclick = () => {
    if (f.mode !== "preview") setMode(f, "preview");
  };
  reloadButton.onclick = () => {
    if (f.mode === "preview") void drawPreview(f);
  };
  return f;
}

function watchMouse(f: EditorFile, cm: CodeMirrorEditor) {
  cm.scrollDOM.addEventListener("scroll", () => hideLink(f));
  cm.dom.addEventListener("mousemove", (e) => {
    f.hover = { x: e.clientX, y: e.clientY };
    if (!e.metaKey) {
      hideLink(f);
      return;
    }
    const box = f.linkBox;
    if (box !== null && e.clientX >= box.left && e.clientX < box.right && e.clientY >= box.top && e.clientY < box.bottom) return;
    waitLink(f);
  });
  cm.dom.addEventListener("mouseleave", () => {
    f.hover = null;
    hideLink(f);
  });
  cm.dom.addEventListener("contextmenu", (e) => {
    if (!e.metaKey || f.outside || f.read !== "ready" || f.server === null || f.body.hidden) return;
    e.preventDefault();
    void askDefinition(f, e.clientX, e.clientY);
  });
}

// The counter passes the given id, so no tab made later takes it (A-46: a file that goes to a window of its own and comes back keeps its place in the layout).
export function openFile(target: string | null, project: string, path: string, relative: string, outside: string | null = null, id?: string) {
  const open = [...files.values()].find((f) => f.target === target && f.project === project && f.path === path && f.relative === relative && f.outside === (outside !== null));
  if (open) {
    open.wantFocus = true;
    return open.id;
  }
  if (id !== undefined) reserveId(id);
  const f = create(id ?? `file:${++lastId}`, target, project, path, relative, outside !== null, outside);
  files.set(f.id, f);
  void load(f);
  return f.id;
}

export function setPreviewReplyTarget(id: string, terminal: string | null) {
  const f = files.get(id);
  if (f) f.replyTerminal = terminal;
}

export function previewReplyTarget(id: string): string | null {
  return files.get(id)?.replyTerminal ?? null;
}

export function reloadPreview(id: string) {
  const f = files.get(id);
  if (!f?.html) return;
  if (f.mode !== "preview") setMode(f, "preview");
  else void drawPreview(f);
}

// A file opened later must not take the id (A-46).
export function reserveId(id: string) {
  lastId = Math.max(lastId, Number(id.slice("file:".length)) || 0);
}

export const filesOf = (target: string | null, project: string) => [...files.values()].filter((f) => f.target === target && f.project === project);

export const hasFileIn = (target: string | null, path: string) => [...files.values()].some((f) => f.target === target && f.path === path);

export const dirtyIds = () => new Set([...files.values()].filter((f) => f.dirty).map((f) => f.id));

export const openedIn = (target: string | null, project: string, path: string) => new Set(filesOf(target, project).filter((f) => !f.outside && f.path === path).map((f) => f.relative));

async function settle(f: EditorFile) {
  await syncRich(f);
  if (f.save === "error") setSave(f, "pending");
  while (canSave(f)) await flush(f);
}

export async function saveFile(id: string) {
  const f = files.get(id);
  if (!f) return true;
  await settle(f);
  return !f.dirty;
}

export async function closeFile(id: string) {
  const f = files.get(id);
  if (!f) return true;
  await settle(f);
  if (f.dirty && !f.blocked) return false;
  hideLink(f);
  clearTimer(f);
  f.cm?.destroy();
  clearRich(f);
  clearPreview(f);
  f.el.remove();
  files.delete(id);
  return true;
}

// Their typing is not saved: there is nothing to save it to.
export function discardFiles(target: string | null, project: string, path: string, relative: string, folder: boolean) {
  const gone = filesOf(target, project).filter((f) => !f.outside && f.path === path && (f.relative === relative || (folder && f.relative.startsWith(`${relative}/`))));
  for (const f of gone) {
    hideLink(f);
    clearTimer(f);
    f.cm?.destroy();
    clearRich(f);
    clearPreview(f);
    f.el.remove();
    files.delete(f.id);
  }
  return gone.length > 0;
}

// Holds the saves and waits for the one on its way, so that nothing is written to the old place once the move is asked for (A-18).
export async function holdFiles(target: string | null, project: string, path: string, relative: string) {
  const moved = filesOf(target, project).filter((f) => !f.outside && f.path === path && !f.held && (f.relative === relative || f.relative.startsWith(`${relative}/`)));
  for (const f of moved) {
    f.held = true;
    clearTimer(f);
  }
  await Promise.all(moved.map((f) => f.writing));
  return (to: string | null) => {
    const open = moved.filter((f) => files.get(f.id) === f);
    for (const f of open) {
      f.held = false;
      if (to !== null) {
        f.relative = to + f.relative.slice(relative.length);
        f.where.textContent = f.relative;
        f.cm?.label(f.relative);
      }
      if (f.dirty && !f.blocked && f.save !== "error") schedule(f);
    }
    return to !== null && open.length > 0;
  };
}

export function renameFile(id: string, relative: string): boolean {
  const f = files.get(id);
  if (!f) return false;
  if (f.relative === relative) return true;
  f.relative = relative;
  f.where.textContent = relative;
  f.cm?.label(relative);
  return true;
}

export function refreshEditors(skip: (target: string | null, path: string, relative: string) => boolean = () => false) {
  for (const f of files.values()) if (f.el.isConnected && !skip(f.target, f.path, f.relative)) void reread(f);
}

export function editorWorktrees() {
  return [...files.values()].filter((f) => f.el.isConnected && !f.outside).map((f) => ({ target: f.target, path: f.path }));
}

export function rereadEditors(target: string | null, path: string, touched: (absolute: string) => boolean) {
  const root = path.replace(/\/+$/, "");
  for (const f of files.values()) if (f.el.isConnected && f.target === target && f.path === path && touched(`${root}/${f.relative}`)) void reread(f, true);
}

export function showEditors(placements: { id: string; host: HTMLElement }[]) {
  const shown = new Set(placements.map((p) => p.id));
  for (const [id, f] of files) {
    if (shown.has(id)) continue;
    f.el.remove();
    if (f.placed) f.out = true;
  }
  for (const { id, host } of placements) {
    const f = files.get(id);
    if (!f) continue;
    const back = f.out;
    f.placed = true;
    f.out = false;
    if (f.el.parentElement !== host) host.replaceChildren(f.el);
    if (f.wantFocus && f.cm !== null && !f.body.hidden) {
      f.wantFocus = false;
      f.cm.focus();
    }
    flushJump(f);
    if (back) void reread(f);
  }
}

// Prevents untrusted or prompt-injected HTML from auto-sending commands or repeatedly posting without explicit owner approval.
function confirmPreviewReply(f: EditorFile, terminal: string, environment: string | null, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = tag("div", "preview-reply-modal");
    const pop = tag("div", "pop pop-confirm preview-reply-dialog");
    pop.setAttribute("role", "alertdialog");
    pop.setAttribute("aria-label", "ターミナルへの返信確認");
    const targetLine = tag("p", "preview-reply-target", `送信先: ${environment ? `${environment} / ` : ""}${terminal}`);
    const pre = tag("pre", "preview-reply-text", text);
    const yes = tag("button", "text-btn primary preview-reply-send", "送る");
    const no = tag("button", "text-btn preview-reply-cancel", "キャンセル");
    yes.type = no.type = "button";
    const actions = tag("div", "popup-actions");
    actions.append(yes, no);
    pop.append(tag("h3", "", "ターミナルに返信を送りますか？"), targetLine, pre, actions);
    backdrop.append(pop);

    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      if (f.cancelReplyConfirm === cancel) f.cancelReplyConfirm = null;
      resolve(ok);
    };
    const cancel = () => finish(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    };
    yes.onclick = () => finish(true);
    no.onclick = cancel;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) cancel();
    };
    f.cancelReplyConfirm = cancel;
    document.addEventListener("keydown", onKey, true);
    document.body.append(backdrop);
    no.focus();
  });
}

// Handles generic preview-tab bridge messages (`tsunagiai:ping` and `tsunagiai:reply`, A-45) strictly verifying `event.source` against an active opaque-origin (`"null"`) preview iframe.
function handlePreviewMessage(event: MessageEvent) {
  if (event.origin !== "null") return;
  let target: EditorFile | null = null;
  for (const f of files.values()) {
    if (f.previewFrame !== null && f.previewFrame.contentWindow === event.source) {
      target = f;
      break;
    }
  }
  if (target === null || target.previewFrame === null) return;
  const data = event.data;
  if (typeof data !== "object" || data === null || typeof (data as { type?: unknown }).type !== "string") return;
  const frame = target.previewFrame;
  const type = (data as { type: string }).type;
  if (type === "tsunagiai:ping") {
    frame.contentWindow?.postMessage({ type: "tsunagiai:ready", canReply: target.replyTerminal !== null }, "*");
    return;
  }
  if (type !== "tsunagiai:reply") return;
  const terminal = target.replyTerminal;
  if (terminal === null) {
    frame.contentWindow?.postMessage({ type: "tsunagiai:reply-result", ok: false, error: "返信先のターミナルが紐づいていません" }, "*");
    return;
  }
  const text = (data as { text?: unknown }).text;
  if (typeof text !== "string") {
    frame.contentWindow?.postMessage({ type: "tsunagiai:reply-result", ok: false, error: "返信テキストが正しくありません" }, "*");
    return;
  }
  if (target.replyPending) {
    frame.contentWindow?.postMessage({ type: "tsunagiai:reply-result", ok: false, error: "送信確認中です" }, "*");
    return;
  }
  const keepOpen = (data as { keepOpen?: unknown }).keepOpen === true;
  const id = target.id;
  const environment = target.target;
  target.replyPending = true;
  void (async () => {
    try {
      const confirmed = await confirmPreviewReply(target, terminal, environment, text);
      if (!confirmed || target.previewFrame !== frame) {
        if (target.previewFrame === frame) {
          frame.contentWindow?.postMessage({ type: "tsunagiai:reply-result", ok: false, error: "キャンセルしました" }, "*");
        }
        return;
      }
      await invoke("orca_preview_reply", { environment, terminal, text });
      if (target.previewFrame === frame) {
        frame.contentWindow?.postMessage({ type: "tsunagiai:reply-result", ok: true }, "*");
        if (!keepOpen) closePreviewTab(id);
      }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (target.previewFrame === frame) {
        frame.contentWindow?.postMessage({ type: "tsunagiai:reply-result", ok: false, error }, "*");
      }
      fail(e);
    } finally {
      target.replyPending = false;
    }
  })();
}

export function initOrcaEditor(on: { changed: () => void; error: (e: unknown) => void; definition: (query: DefinitionQuery) => void; serve: (target: string | null, project: string, path: string, server: string) => void; mayAsk: (target: string | null, path: string, server: string) => boolean; closePreviewTab?: (id: string) => void }) {
  changed = on.changed;
  fail = on.error;
  definition = on.definition;
  serve = on.serve;
  mayAsk = on.mayAsk;
  closePreviewTab = on.closePreviewTab ?? (() => {});
  window.addEventListener("message", handlePreviewMessage);
  document.addEventListener("selectionchange", placeRichBands);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Meta" || e.repeat) return;
    for (const f of files.values()) if (f.hover !== null && f.el.isConnected) waitLink(f);
  });
  document.addEventListener("keyup", (e) => {
    if (e.key === "Meta") hideLinks();
  });
  window.addEventListener("blur", hideLinks);
  window.addEventListener("pagehide", () => {
    for (const f of files.values()) void flush(f);
  });
}
