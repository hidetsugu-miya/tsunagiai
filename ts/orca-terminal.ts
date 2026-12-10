// This module is the one place that loads and draws xterm.js. Each screen that shows terminals is an owner (`showTerminals`), and it shows and hides only its own; a terminal that two owners want goes to the one that asked last.
// A terminal is sized as Orca's own client sizes it: the snapshot is drawn at Orca's size and then fitted to the pane, and the pane's size (FitAddon's proposal, always) is claimed when it differs. `desktop-fit` fits the pane and claims it when Orca has another size, `remote-desktop-fit` and `mobile-fit` give the terminal Orca's size with no fit, and the subscription only registers the pane's size. A change of the pane takes the size back from `remote-desktop-fit`, never from `mobile-fit`.
// This machine's Orca has no stream on its socket (it answers `method_not_supported`): without a pairing, or while the stream of the pairing cannot connect, its terminals are mirrors read every second (`orca_terminal_read`); a mirror has no colors and its size is not sent.
// The keys typed go one send at a time, to the handle of the terminal they were typed in, and the keys typed while a send is on its way go together in the next one.
// Those not sent yet are sent on when the terminal stops showing (another tab, screen or a hidden window), to the terminal they were typed in, and dropped when it goes. Nothing a terminal prints or is typed is kept or logged here.
// A program that asks for the clipboard with OSC 52 (Claude Code does, for what is selected while it tracks the mouse) gets it, as in Orca's own terminal: a write is made only from what the terminal prints live, not from a snapshot or a mirror frame drawn again, and a read ("?") is never answered.
// The request comes by the stream, outside a user action, and WKWebView may refuse the write: the latest text is then held, and the next copy event (⌘C or Edit > Copy) puts it in the clipboard when xterm.js has no selection.
// Option+drag selects in xterm.js while a program tracks the mouse (`macOptionClickForcesSelection`, as Orca sets it).
import type { Appearance } from "./bindings/Appearance";
import type { AttachedFile } from "./bindings/AttachedFile";
import type { ClaudeCodeEvent } from "./bindings/ClaudeCodeEvent";
import type { OrcaFitMode } from "./bindings/OrcaFitMode";
import type { OrcaTermEvent } from "./bindings/OrcaTermEvent";
import type { OrcaTermPath } from "./bindings/OrcaTermPath";
import type { ClaudeCodePermissionMode } from "./bindings/ClaudeCodePermissionMode";
import type { TerminalColors } from "./bindings/TerminalColors";
import { $, composing } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { EYE_SVG, FILE_SVG, OPEN_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { type MenuItem, openMenu } from "./menu.js";
import { listenForFiles, readFiles, uploadAttachments } from "./orca-attach.js";
import { loadTerminalLibs, terminalLibsReady } from "./vendor-load.js";

const SCROLLBACK = 5000;
const MIRROR_MS = 1000;
// A saved environment's screen is read by a process of Orca's CLI each time, slower than this machine's socket.
const MIRROR_ENV_MS = 2000;
const FIT_DELAY_MS = 50;
// A claim of the same size is not sent again within this time, as Orca's own client does (Orca answers a claim that changes nothing with no event, so this is only a guard against a loop).
const CLAIM_REPEAT_MS = 1000;
// Rust takes 100,000.
const SEND_LIMIT = 50_000;
const CLEAR = "\x1b[2J\x1b[3J\x1b[H";
// `terminal_not_writable` is what Orca's refusal of keys to a terminal that ended says.
const ENDED_LINE = "\r\n\x1b[2m（ターミナルは終了しました）\x1b[0m";
const NOT_WRITABLE = "terminal_not_writable";
// An OSC 52 request holds at most this many base64 characters, as in Orca's own terminal (128 KiB).
const OSC52_LIMIT = 128 * 1024;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

// Orca's own list (1.4.254): it names SF Mono, which most Macs do not have as a font, so both draw with Menlo there. `ui-monospace` is the real SF Mono in WKWebView, whose cells are wider.
const DEFAULT_FONT = '"SF Mono", Menlo, Monaco, monospace';
const DEFAULT_FONT_SIZE = 13;
const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"];

// What a link in the text is: it starts with http:// or https:// and ends before a space, a quote, a bracket, or a full-width punctuation mark or bracket (U+3000 to U+303F and U+FF00 to U+FFEF), so a URL in a Japanese sentence is cut where the sentence goes on.
const URL_REGEX = /(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\^<>`\u3000-\u303f\uff00-\uffef]*[^\s"':,.!?{}|\\^~[\]`()<>\u3000-\u303f\uff00-\uffef]/;

const FILE_LINK = /^file:/i;

const SCHEME_URL_REGEX = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'`()[\]{}<>|\u3000-\u303f\uff00-\uffef]*/g;
const PATH_TOKEN_REGEX = /[^\s"'`()[\]{}<>|*?;:\\\u3000-\u303f\uff00-\uffef]+/g;
const TRAILING_PUNCT = /[.,!~]+$/;
// A single-segment file name (no `/`) must carry a letter-starting extension so plain words and version numbers are skipped.
const SINGLE_FILE_REGEX = /^[^/.][^/]*\.[A-Za-z][A-Za-z0-9_-]{0,15}$/;

export type TermPathAction = "preview" | "editor" | "outside" | "browser" | "image";

export const pathToFileUri = (path: string) => `file://${path.split("/").map(encodeURIComponent).join("/")}`;

export function fileUriToHtmlPath(uri: string): string | null {
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:") return null;
    const path = decodeURIComponent(url.pathname);
    return path.startsWith("/") && /\.html?$/i.test(path) ? path : null;
  } catch {
    return null;
  }
}

// `onEnd` is called only when the process ends by itself with the exit code 0: when it could not start, or ended with an exit code or a signal, the message stays drawn.
export interface TermSource {
  kind: "stream" | "mirror" | "pty";
  handle: string;
  path: string;
  environment: string | null;
  pty?: {
    builtinTools: boolean;
    permissionMode: ClaudeCodePermissionMode;
    prompt: string | null;
    onEnd?: () => void;
  };
  onGone?: () => void;
  ended?: boolean;
}

export interface Placement {
  id: string;
  source: TermSource;
  host: HTMLElement;
}

interface PaneSize {
  cols: number;
  rows: number;
}

interface Instance {
  term: XTerm;
  fit: { fit(): void; proposeDimensions(): PaneSize | undefined };
  el: HTMLElement;
  source: TermSource;
  host: HTMLElement | null;
  // The owner that showed it last, kept while it waits in the stash: only the Orca screen's own are pruned with the list of Orca.
  owner: string;
  channel: { onmessage: (event: never) => void } | null;
  // The number of the showing of its stream: Rust ends a showing only by a close of the same number, whatever order the calls arrive in.
  generation: number;
  fitMode: OrcaFitMode | null;
  pane: PaneSize | null;
  claimed: (PaneSize & { at: number }) | null;
  timer: number | null;
  last: string | null;
  reading: boolean;
  pending: string;
  sending: boolean;
  // A send failed and none has worked since: the failure is reported once, not at every key typed.
  failing: boolean;
  // The writes on their way that draw a screen again (a snapshot, a mirror frame): an OSC 52 request in them is not made.
  replaying: number;
  copy: string | null;
  copyQueued: boolean;
  ready: Promise<number | null>;
  ended: boolean;
  cancelLink: () => void;
  // The WebGL addon while the terminal is shown and has one, else null: a terminal that waits in the stash lets it go (#2012).
  webgl: InstanceType<typeof WebglAddon.WebglAddon> | null;
}

const instances = new Map<string, Instance>();
const shown = new Set<string>();
const owners = new Map<string, string>();
const ORCA_SCREEN = "orca";
// A `file:` link opens a file there only, as the editor of that screen is where it goes.
const DEVELOPMENT_OWNERS = new Set([ORCA_SCREEN, "orca-peek", "orca-popout"]);
let focusedId: string | null = null;
const watched = new Set<HTMLElement>();
let streamSeq = 0;
const listening = new WeakSet<HTMLElement>();
let onError: (e: unknown) => void = () => {};
let onFileLink: (source: TermSource, uri: string) => void = () => {};
let onTermPath: (source: TermSource, target: OrcaTermPath, action: TermPathAction) => void = () => {};
let chosenFont: { family: string | null; size: number } = { family: null, size: DEFAULT_FONT_SIZE };
export type ThemeColors = { light: TerminalColors; dark: TerminalColors; appearance: Appearance };
let themeColors: ThemeColors | null = null;
const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");

// The cell size is measured with the font, so the fit is made again once the fonts are there.
const resizes = new ResizeObserver(() => fitSoon());
const stash = () => $("orca-stash");
const shownInstances = () => [...shown].flatMap((id) => instances.get(id) ?? []);

const termColors = (): TerminalColors | null => {
  const dark = themeColors && themeColors.appearance !== "system" ? themeColors.appearance === "dark" : darkScheme.matches;
  return (dark ? themeColors?.dark : themeColors?.light) ?? null;
};

function xtermTheme(): Record<string, unknown> {
  const style = getComputedStyle(document.documentElement);
  const colors = termColors();
  const theme: Record<string, unknown> = {
    background: colors?.background ?? style.getPropertyValue("--term-bg").trim(),
    foreground: colors?.foreground ?? style.getPropertyValue("--term-fg").trim(),
    cursor: colors?.cursor ?? undefined,
    cursorAccent: colors?.cursorAccent ?? undefined,
    selectionBackground: colors?.selectionBackground ?? undefined,
    selectionForeground: colors?.selectionForeground ?? undefined,
  };
  // The colors 16 and over go in `extendedAnsi` from its index 0; one that is not set (an empty string) stays xterm.js's.
  const extended: string[] = [];
  for (const { index, color } of colors?.palette ?? []) {
    if (index < ANSI.length) theme[ANSI[index]!] = color;
    else {
      while (extended.length < index - ANSI.length) extended.push("");
      extended[index - ANSI.length] = color;
    }
  }
  if (extended.length) theme.extendedAnsi = extended;
  return theme;
}

function termOptions() {
  return { fontFamily: [...(chosenFont.family ? [JSON.stringify(chosenFont.family)] : []), DEFAULT_FONT].join(", "), fontSize: chosenFont.size, fontWeight: "normal", theme: xtermTheme() };
}

function drawLook() {
  const options = termOptions();
  for (const { term } of instances.values()) Object.assign(term.options, options);
  for (const { host } of shownInstances()) if (host) host.style.background = termColors()?.background ?? "";
}

export function applyTerminalFont(next: { family: string | null; size: number }) {
  chosenFont = next;
  drawLook();
  fitSoon();
}

// Draws the theme chosen in the settings (A-14, A-15) in every terminal (null: the app's own).
export function applyTerminalTheme(next: ThemeColors | null) {
  themeColors = next;
  drawLook();
}

function osc52Text(data: string): string | null {
  const semi = data.indexOf(";");
  if (semi === -1) return null;
  const target = data.slice(0, semi);
  if (target !== "" && target !== "c") return null;
  const payload = data.slice(semi + 1);
  if (payload.length > OSC52_LIMIT) return null;
  const base64 = payload.replace(/\s/g, "");
  if (!BASE64.test(base64)) return null;
  try {
    const binary = atob(base64);
    const text = new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

// Requests of one chunk write only the last (as Orca's own terminal does).
function copyLater(instance: Instance, text: string) {
  instance.copy = text;
  if (instance.copyQueued) return;
  instance.copyQueued = true;
  queueMicrotask(() => {
    instance.copyQueued = false;
    const latest = instance.copy;
    if (latest === null) return;
    navigator.clipboard
      .writeText(latest)
      .then(() => {
        if (instance.copy === latest) instance.copy = null;
      })
      .catch(() => {});
  });
}

// xterm.js parses the writes in order and calls the callback of each right after its parse, so the count is up only while `data` itself is parsed, and the live output queued before it keeps its requests.
function writeAgain(instance: Instance, data: string, done?: () => void) {
  instance.term.write("", () => {
    instance.replaying++;
  });
  instance.term.write(data, () => {
    instance.replaying--;
    done?.();
  });
}

// A terminal that is not shown lets its addon go (`releaseWebgl`), because WKWebView keeps only a limited number of WebGL contexts, and the older terminals would fall back to the DOM renderer for good (#2012).
// The E2E build keeps the DOM renderer, because its specs read the text of `.xterm-rows`; only e2e/fixtures.js sets `__e2e_timers__` (even when empty), and a spec that wants WebGL sets `__e2e_webgl__`.
function useWebgl(instance: Instance) {
  if ("__e2e_timers__" in window && !window.__e2e_webgl__) return;
  try {
    const webgl = new WebglAddon.WebglAddon();
    webgl.onContextLoss(() => {
      webgl.dispose();
      if (instance.webgl === webgl) instance.webgl = null;
    });
    instance.term.loadAddon(webgl);
    instance.webgl = webgl;
  } catch {
  }
}

function releaseWebgl(instance: Instance) {
  instance.webgl?.dispose();
  instance.webgl = null;
}

type TermCell = { startX: number; endX: number; y: number };
type PathSpan = { text: string; from: TermCell; to: TermCell };
type LogicalLine = { text: string; cells: TermCell[]; first: number; last: number };

function readLogicalLine(term: XTerm, bufferLineNumber: number): LogicalLine | null {
  const buffer = term.buffer.active;
  const lineIndex = bufferLineNumber - 1;
  if (!buffer.getLine(lineIndex)) return null;
  let start = lineIndex;
  let back = 0;
  while (start > 0 && back < 2048) {
    const line = buffer.getLine(start);
    if (!line?.isWrapped) break;
    const prev = buffer.getLine(start - 1);
    if (!prev) break;
    start--;
    back += prev.length;
  }
  const cell = buffer.getNullCell();
  const padCell = buffer.getNullCell();
  const cells: TermCell[] = [];
  let text = "";
  let last = start;
  for (let y = start; text.length < 4096; y++) {
    const line = buffer.getLine(y);
    if (!line || (y > start && !line.isWrapped)) break;
    last = y;
    const next = buffer.getLine(y + 1);
    for (let x = 0; x < line.length; x++) {
      line.getCell(x, cell);
      const width = cell.getWidth();
      if (width === 0) continue;
      const chars = cell.getChars();
      // xterm.js leaves the last cell empty when a wide character wraps to the next line; skip that padding cell so the joined text matches what the program printed.
      if (chars === "" && x === line.length - 1 && next?.isWrapped) {
        next.getCell(0, padCell);
        if (padCell.getWidth() === 2) continue;
      }
      const str = chars || " ";
      text += str;
      for (let k = 0; k < str.length; k++) cells.push({ startX: x + 1, endX: x + width, y: y + 1 });
    }
  }
  return { text, cells, first: start, last };
}

// A program that wraps its own output at a narrow width (Claude Code, say) ends each row with a newline of its own and indents the next one, so the rows are separate logical lines (A-8, #1929).
// The candidates of one logical line are found by `findPathCandidates` on its own as before, so two paths on two rows stay two paths: the joined one is checked by `orca_term_path` and is no link when no such file is there.
const HARD_WRAP_REACH = 3;
const HARD_WRAP_MAX_CHARS = 1024;
function findHardWrapped(term: XTerm, bufferLineNumber: number, line: LogicalLine): PathSpan[] {
  const blank = (l: LogicalLine) => l.text.trim() === "";
  if (blank(line)) return [];
  const window = [line];
  for (let i = 0; i < HARD_WRAP_REACH; i++) {
    const head = window[0]!;
    if (head.first === 0 || !/^\s/.test(head.text)) break;
    const prev = readLogicalLine(term, head.first);
    if (!prev || blank(prev)) break;
    window.unshift(prev);
  }
  for (let i = 0; i < HARD_WRAP_REACH; i++) {
    const tail = window[window.length - 1]!;
    const next = readLogicalLine(term, tail.last + 2);
    if (!next || blank(next) || !/^\s/.test(next.text)) break;
    window.push(next);
  }
  if (window.length === 1) return [];
  let text = "";
  const cells: TermCell[] = [];
  const joins: number[] = [];
  for (const part of window) {
    const lead = part.text.length - part.text.trimStart().length;
    const end = part.text.trimEnd().length;
    joins.push(text.length);
    text += part.text.slice(lead, end);
    for (let k = lead; k < end; k++) cells.push(part.cells[k]!);
  }
  const out: PathSpan[] = [];
  for (const c of findPathCandidates(text)) {
    if (!c.text.includes("/") || c.text.length > HARD_WRAP_MAX_CHARS) continue;
    if (!joins.some((j) => j > 0 && c.start < j && j < c.end)) continue;
    const from = cells[c.start];
    const to = cells[c.end - 1];
    if (from && to && from.y <= bufferLineNumber && bufferLineNumber <= to.y) out.push({ text: c.text, from, to });
  }
  return out;
}

function isPathCandidate(token: string): boolean {
  if (token.startsWith("//") || token.endsWith("/") || token.includes("//")) return false;
  if (token.includes("/")) {
    const trimmed = token.startsWith("/") ? token.slice(1) : token.startsWith("./") ? token.slice(2) : token;
    if (trimmed === "") return false;
    return !trimmed.split("/").some((part) => part === "" || part === "." || part === "..");
  }
  return SINGLE_FILE_REGEX.test(token);
}

function findPathCandidates(text: string): { text: string; start: number; end: number }[] {
  const urls: [number, number][] = [];
  for (const m of text.matchAll(SCHEME_URL_REGEX)) urls.push([m.index, m.index + m[0].length]);
  const out: { text: string; start: number; end: number }[] = [];
  for (const m of text.matchAll(PATH_TOKEN_REGEX)) {
    const start = m.index;
    const trimmed = m[0].replace(TRAILING_PUNCT, "");
    if (!trimmed) continue;
    const end = start + trimmed.length;
    if (urls.some(([uStart, uEnd]) => start < uEnd && end > uStart)) continue;
    if (isPathCandidate(trimmed)) out.push({ text: trimmed, start, end });
  }
  return out;
}

// Short-lived, so a repeated hover over the same line reuses the answer without another IPC or remote RPC.
const TERM_PATH_CACHE_TTL_MS = 30_000;
const TERM_PATH_CACHE_MAX = 512;
const TERM_PATH_DEBOUNCE_MS = 120;
const termPathCache = new Map<string, { value: OrcaTermPath | null; expiresAt: number }>();

function termPathCacheKey(environment: string | null, path: string, text: string): string {
  return `${environment === null ? "local" : `env:${environment}`}\0${path}\0${text}`;
}

function readTermPathCache(key: string, now: number): { hit: true; value: OrcaTermPath | null } | { hit: false } {
  const entry = termPathCache.get(key);
  if (!entry) return { hit: false };
  if (entry.expiresAt <= now) {
    termPathCache.delete(key);
    return { hit: false };
  }
  return { hit: true, value: entry.value };
}

function writeTermPathCache(key: string, value: OrcaTermPath | null, now: number) {
  termPathCache.delete(key);
  termPathCache.set(key, { value, expiresAt: now + TERM_PATH_CACHE_TTL_MS });
  while (termPathCache.size > TERM_PATH_CACHE_MAX) {
    const oldest = termPathCache.keys().next().value;
    if (oldest === undefined) break;
    termPathCache.delete(oldest);
  }
}

function openPathMenu(anchor: HTMLElement, source: TermSource, target: OrcaTermPath, at: { x: number; y: number }) {
  const row = (label: string, icon: string, action: TermPathAction): MenuItem => ({
    label,
    color: "var(--accent)",
    icon,
    current: false,
    pick: () => onTermPath(source, target, action),
  });
  const view = row("画像を見る", EYE_SVG, "image");
  let items: MenuItem[];
  if (target.kind === "outside") {
    // A saved environment's file is not on this Mac, so the default app cannot open it there (A-33).
    items = target.image ? [view, ...(source.environment === null ? [row("既定のアプリで開く", OPEN_SVG, "outside")] : [])] : [row("既定のアプリで開く", OPEN_SVG, "outside")];
  } else if (target.image) items = [view, row("エディタで開く", FILE_SVG, "editor")];
  else if (target.html) items = [row("プレビューで開く", EYE_SVG, "preview"), row("エディタで開く", FILE_SVG, "editor")];
  else items = [row("エディタで開く", FILE_SVG, "editor")];
  openMenu(anchor, items, { at });
}

function newInstance(source: TermSource, owner: string): Instance {
  const el = document.createElement("div");
  el.className = "orca-term-box";
  el.hidden = true;
  stash().append(el);
  // Only ⌘ with the left button opens a link. Any other link, a `file:` link of a terminal of another screen included, goes to Rust, which opens http and https URLs and refuses the others (an OSC 8 link may name any: xterm.js drops a non-http one before this unless `allowNonHttpProtocols` is set, as Orca sets it).
  const open = (event: MouseEvent, uri: string) => {
    if (!event.metaKey || event.ctrlKey || event.altKey || event.button !== 0) return;
    if (FILE_LINK.test(uri) && instance.source.path !== "" && DEVELOPMENT_OWNERS.has(instance.owner)) onFileLink(instance.source, uri);
    else invoke("orca_open_url", { url: uri }).catch(onError);
    term.clearSelection();
  };
  const hover = (_event: MouseEvent, uri: string) => {
    el.title = uri;
  };
  const leave = () => {
    el.title = "";
  };
  const term = new Terminal({
    scrollback: SCROLLBACK,
    cursorBlink: true,
    macOptionClickForcesSelection: true,
    allowProposedApi: true,
    linkHandler: { allowNonHttpProtocols: true, activate: open, hover, leave },
    ...termOptions(),
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon.Unicode11Addon());
  term.unicode.activeVersion = "11";
  term.loadAddon(new WebLinksAddon.WebLinksAddon(open, { hover, leave, urlRegex: URL_REGEX }));
  let hoveredPath: OrcaTermPath | null = null;
  let linkGeneration = 0;
  let pendingLinkTimer: number | null = null;
  let pendingLinkCancel: (() => void) | null = null;
  const cancelPendingLink = () => {
    if (pendingLinkTimer !== null) {
      clearTimeout(pendingLinkTimer);
      pendingLinkTimer = null;
    }
    if (pendingLinkCancel !== null) {
      const cancel = pendingLinkCancel;
      pendingLinkCancel = null;
      cancel();
    }
  };
  term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      cancelPendingLink();
      const gen = ++linkGeneration;
      const { path, environment } = instance.source;
      if (path === "" || !DEVELOPMENT_OWNERS.has(instance.owner)) {
        callback(undefined);
        return;
      }
      const line = readLogicalLine(term, bufferLineNumber);
      if (!line) {
        callback(undefined);
        return;
      }
      const candidates: PathSpan[] = [];
      for (const c of findPathCandidates(line.text)) {
        const from = line.cells[c.start];
        const to = line.cells[c.end - 1];
        if (from && to) candidates.push({ text: c.text, from, to });
      }
      candidates.push(...findHardWrapped(term, bufferLineNumber, line));
      if (candidates.length === 0) {
        callback(undefined);
        return;
      }
      const resolved = new Map<string, OrcaTermPath>();
      const missing: string[] = [];
      const now = Date.now();
      for (const text of new Set(candidates.map((c) => c.text))) {
        const cached = readTermPathCache(termPathCacheKey(environment, path, text), now);
        if (cached.hit) {
          if (cached.value !== null) resolved.set(text, cached.value);
        } else {
          missing.push(text);
        }
      }
      const finish = () => {
        const links: XTermLink[] = [];
        for (const c of candidates) {
          const hit = resolved.get(c.text);
          if (!hit) continue;
          links.push({
            range: { start: { x: c.from.startX, y: c.from.y }, end: { x: c.to.endX, y: c.to.y } },
            text: c.text,
            activate: (event) => {
              const action: TermPathAction | null = hit.image ? "image" : hit.html ? "browser" : null;
              if (!event.metaKey || event.ctrlKey || event.altKey || event.button !== 0 || action === null) return;
              if (instance.source.path === "" || !DEVELOPMENT_OWNERS.has(instance.owner)) return;
              onTermPath(instance.source, hit, action);
              term.clearSelection();
            },
            hover: () => {
              hoveredPath = hit;
            },
            leave: () => {
              if (hoveredPath === hit) hoveredPath = null;
            },
          });
        }
        callback(links.length > 0 ? links : undefined);
      };
      if (missing.length === 0) {
        finish();
        return;
      }
      pendingLinkCancel = () => callback(undefined);
      pendingLinkTimer = window.setTimeout(() => {
        pendingLinkTimer = null;
        pendingLinkCancel = null;
        if (gen !== linkGeneration || !el.isConnected) {
          callback(undefined);
          return;
        }
        void invoke("orca_term_path", { texts: missing, path, environment })
          .then(
            (results) => {
              const settledAt = Date.now();
              for (let i = 0; i < missing.length; i++) {
                const text = missing[i]!;
                const hit = results[i] ?? null;
                writeTermPathCache(termPathCacheKey(environment, path, text), hit, settledAt);
                if (hit !== null) resolved.set(text, hit);
              }
            },
            () => {
              // Do not cache transient IPC failures so a later hover can retry.
            },
          )
          .then(() => {
            if (gen !== linkGeneration) {
              callback(undefined);
              return;
            }
            finish();
          });
      }, TERM_PATH_DEBOUNCE_MS);
    },
  });
  term.open(el);
  const instance: Instance = { term, fit, el, source, host: null, owner, channel: null, generation: 0, fitMode: null, pane: null, claimed: null, timer: null, last: null, reading: false, pending: "", sending: false, failing: false, replaying: 0, copy: null, copyQueued: false, ready: Promise.resolve(null), ended: false, cancelLink: cancelPendingLink, webgl: null };
  el.addEventListener("mouseleave", () => {
    hoveredPath = null;
    ++linkGeneration;
    cancelPendingLink();
  });
  el.addEventListener("contextmenu", (event) => {
    const target = hoveredPath;
    if (target === null || instance.source.path === "" || !DEVELOPMENT_OWNERS.has(instance.owner)) return;
    event.preventDefault();
    openPathMenu(el, instance.source, target, { x: event.clientX, y: event.clientY });
  });
  // The clipboard request of a program. Returning true says it was handled, so xterm.js passes it on to nobody.
  term.parser.registerOscHandler(52, (data) => {
    const text = instance.replaying > 0 ? null : osc52Text(data);
    if (text !== null) copyLater(instance, text);
    return true;
  });
  // A new selection makes the held text old. xterm.js also says a change when there is none (a mouse mode, the alternate screen and a resize do), which Claude Code sends often: that leaves the held text.
  term.onSelectionChange(() => {
    if (term.hasSelection()) instance.copy = null;
  });
  // The copy of the user (⌘C, Edit > Copy) takes the held text when xterm.js has no selection to copy; xterm.js copies its own selection before this, on the element inside.
  el.addEventListener("copy", (event) => {
    if (instance.copy === null || term.hasSelection() || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", instance.copy);
    event.preventDefault();
    instance.copy = null;
  });
  term.onData((data) => {
    instance.pending += data;
    sendKeys(instance);
  });
  // Shift+Enter makes a newline in the input of Claude Code, which a plain Enter would send. ESC CR is what Orca sends for it when the program has not asked for the Kitty protocol, which xterm.js has none of.
  // All three events of the key are kept from xterm.js, or its keypress would send Enter too; the text goes once, at the keydown.
  term.attachCustomKeyEventHandler((event) => {
    if (composing(event) || event.key !== "Enter" || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return true;
    if (event.type === "keydown") {
      event.preventDefault();
      instance.pending += "\x1b\r";
      sendKeys(instance);
    }
    return false;
  });
  return instance;
}

// The size the pane fits now, as FitAddon proposes it, null while the pane has no size. Every subscription, claim and send of a stream carries this size and not the xterm's own, which Orca's size can hold elsewhere.
function paneSize(instance: Instance): PaneSize | null {
  if (!instance.host || instance.host.hidden) return null;
  const size = instance.fit.proposeDimensions();
  return size && size.cols > 0 && size.rows > 0 ? { cols: size.cols, rows: size.rows } : null;
}

function claimPane(instance: Instance, size: PaneSize) {
  const last = instance.claimed;
  const now = Date.now();
  if (last && last.cols === size.cols && last.rows === size.rows && now - last.at < CLAIM_REPEAT_MS) return;
  instance.claimed = { ...size, at: now };
  invoke("orca_stream_viewport", { environment: instance.source.environment, handle: instance.source.handle, viewport: size }).catch(() => {});
}

function fitAndClaim(instance: Instance, was: PaneSize | null) {
  const size = paneSize(instance);
  if (!size || instance.channel === null) return;
  instance.pane = size;
  instance.fit.fit();
  if (was && (was.cols !== size.cols || was.rows !== size.rows)) claimPane(instance, size);
}

function fitStream(instance: Instance) {
  const size = paneSize(instance);
  if (!size) return;
  const before = instance.pane;
  instance.pane = size;
  const claims = instance.channel !== null && (!before || before.cols !== size.cols || before.rows !== size.rows) && document.hasFocus();
  if (instance.fitMode === "mobile-fit" || (instance.fitMode === "remote-desktop-fit" && !claims)) return;
  instance.fit.fit();
  if (claims) claimPane(instance, size);
}

function fitInstance(instance: Instance) {
  if (!instance.host || instance.host.hidden) return;
  if (instance.source.kind === "stream") {
    fitStream(instance);
    return;
  }
  const { cols, rows } = instance.term;
  instance.fit.fit();
  if (instance.source.kind === "pty" && instance.channel !== null && (instance.term.cols !== cols || instance.term.rows !== rows)) {
    const viewport = { cols: instance.term.cols, rows: instance.term.rows };
    void instance.ready.then(() => {
      if (!instance.ended) invoke("claude_code_resize", { id: instance.source.handle, viewport }).catch(() => {});
    });
  }
}

// A drag of the divider or of the window changes the size many times a second, and each fit reflows the scrollback: fit once the size has rested.
let fitTimer: number | null = null;
function fitSoon() {
  if (fitTimer !== null) clearTimeout(fitTimer);
  fitTimer = window.setTimeout(() => {
    fitTimer = null;
    for (const instance of shownInstances()) fitInstance(instance);
  }, FIT_DELAY_MS);
}

// It does nothing for a terminal that ended already, so the line is never written twice.
function endTerminal(instance: Instance, line: string | null) {
  if (instance.ended) return;
  instance.ended = true;
  instance.pending = "";
  stop(instance);
  if (line !== null) instance.term.write(line);
}

async function sendKeys(instance: Instance) {
  if (instance.ended) instance.pending = "";
  if (instance.sending || !instance.pending) return;
  const text = instance.pending.slice(0, SEND_LIMIT);
  instance.pending = instance.pending.slice(text.length);
  instance.sending = true;
  try {
    if (instance.source.kind === "pty") {
      await instance.ready;
      if (!instance.ended) await invoke("claude_code_input", { id: instance.source.handle, text });
    } else if (instance.source.kind === "stream") await invoke("orca_stream_input", { environment: instance.source.environment, handle: instance.source.handle, text, viewport: paneSize(instance) });
    else await invoke("orca_terminal_input", { handle: instance.source.handle, text, ...mirrorTarget(instance) });
    instance.failing = false;
  } catch (e) {
    if (instance.source.kind !== "pty" && String(e).includes(NOT_WRITABLE)) {
      // Orca refuses keys to a terminal that ended: that is its end, and no failure.
      endTerminal(instance, ENDED_LINE);
      instance.source.onGone?.();
    } else if (!instance.failing) {
      onError(e);
      instance.failing = true;
    }
  }
  instance.sending = false;
  sendKeys(instance);
  if (instance.source.kind === "mirror") setTimeout(() => instance.timer !== null && readFrame(instance), 150);
}

function runsOf(files: { text: string; bracketed: boolean }[]) {
  const runs: { text: string; bracketed: boolean }[] = [];
  for (const f of files) {
    const last = runs[runs.length - 1];
    if (last && last.bracketed === f.bracketed) last.text += f.text;
    else runs.push({ text: f.text, bracketed: f.bracketed });
  }
  return runs;
}

async function attach(host: HTMLElement, files: File[]) {
  const instance = shownInstances().find((i) => i.host === host);
  if (!instance || instance.source.kind === "pty") return;
  const read = await readFiles(files);
  if (read.message !== null) onError(read.message);
  if (!read.files.length) return;
  try {
    const attached: AttachedFile[] = await uploadAttachments(read.files, instance.source.path, instance.source.environment);
    // The paths go only to the terminal the files were put on. An image path is a paste (a program that asked for the bracketed paste gets it as one); any other file is typed as it is, by the same route as the keys.
    if (instance.host === host && !instance.ended) {
      for (const run of runsOf(attached)) {
        if (run.bracketed) instance.term.paste(run.text);
        else {
          instance.pending += run.text;
          sendKeys(instance);
        }
      }
    }
  } catch (e) {
    onError(e);
  }
}

const NOT_LISTED = "宛先のターミナルは終了したか、見つかりません";

const mirrorTarget = (instance: Instance) => (instance.source.environment === null ? {} : { environment: instance.source.environment });

async function readFrame(instance: Instance) {
  if (instance.reading) return;
  instance.reading = true;
  try {
    const lines = await invoke("orca_terminal_read", { handle: instance.source.handle, ...mirrorTarget(instance) });
    // A read that was on its way when the terminal ended draws nothing: the line of its end stays the last.
    if (instance.ended) return;
    const text = lines.join("\r\n");
    if (text !== instance.last) {
      instance.last = text;
      writeAgain(instance, CLEAR + text);
    }
  } catch (e) {
    if (instance.source.onGone && String(e).includes(NOT_LISTED)) {
      stopMirror(instance);
      instance.source.onGone();
    }
  } finally {
    instance.reading = false;
  }
}

function startMirror(instance: Instance) {
  if (instance.timer !== null || document.hidden || instance.ended) return;
  readFrame(instance);
  instance.timer = window.setInterval(() => readFrame(instance), instance.source.environment === null ? periodMs("orcaMirror", MIRROR_MS) : MIRROR_ENV_MS);
}

function stopMirror(instance: Instance) {
  if (instance.timer !== null) clearInterval(instance.timer);
  instance.timer = null;
}

function drawEvent(instance: Instance, event: OrcaTermEvent) {
  const term = instance.term;
  if (event.kind === "snapshot") {
    // The screen now replaces everything drawn before (a resubscription after a lost connection sends it again).
    term.reset();
    instance.copy = null;
    const was = event.cols && event.rows ? { cols: event.cols, rows: event.rows } : null;
    if (was) term.resize(was.cols, was.rows);
    const generation = instance.generation;
    writeAgain(instance, event.data, () => {
      if (instance.generation === generation) fitAndClaim(instance, was);
    });
  } else if (event.kind === "output") {
    term.write(event.data);
  } else if (event.kind === "size") {
    // The sizes of `desktop-fit` may be 0.
    instance.fitMode = event.mode;
    if (event.mode === "desktop-fit") fitAndClaim(instance, event);
    else term.resize(event.cols, event.rows);
  } else {
    endTerminal(instance, `\r\n\x1b[2m（ターミナルとのつながりが終わりました${event.message ? `: ${event.message}` : ""}）\x1b[0m`);
    instance.source.onGone?.();
  }
}

function startStream(instance: Instance) {
  if (document.hidden || instance.channel !== null || instance.ended) return;
  const channel = new window.__TAURI__.core.Channel<OrcaTermEvent>();
  instance.channel = channel;
  channel.onmessage = (event) => {
    if (instance.channel === channel) drawEvent(instance, event);
  };
  instance.fitMode = null;
  instance.claimed = null;
  instance.fit.fit();
  const viewport = paneSize(instance) ?? { cols: instance.term.cols, rows: instance.term.rows };
  instance.pane = viewport;
  instance.generation = ++streamSeq;
  invoke("orca_stream_terminal", { environment: instance.source.environment, handle: instance.source.handle, generation: instance.generation, viewport, channel }).catch((e) => {
    if (instance.channel === channel) drawEvent(instance, { kind: "ended", message: String(e) });
  });
}

// Ends the stream of a terminal, so Orca gives it back its own size. The close names the terminal and its showing, so it ends no other stream, and it cannot end a showing made after it.
function stopStream(instance: Instance) {
  if (instance.channel === null) return;
  instance.channel = null;
  invoke("orca_stream_terminal_close", { environment: instance.source.environment, handle: instance.source.handle, generation: instance.generation }).catch(() => {});
}

function drawPty(instance: Instance, event: ClaudeCodeEvent) {
  if (event.kind === "output") {
    instance.term.write(event.data);
  } else {
    instance.ended = true;
    instance.term.write(`\r\n\x1b[2m${event.message}\x1b[0m`);
  }
}

function restartPty(instance: Instance) {
  instance.channel = null;
  instance.ended = false;
  instance.term.reset();
}

function startPty(instance: Instance) {
  if (document.hidden || instance.channel !== null || instance.ended) return;
  const channel = new window.__TAURI__.core.Channel<ClaudeCodeEvent>();
  instance.channel = channel;
  channel.onmessage = (event) => {
    if (instance.channel !== channel) return;
    drawPty(instance, event);
    if (event.kind === "ended" && event.clean) instance.source.pty?.onEnd?.();
  };
  instance.fit.fit();
  const viewport = { cols: instance.term.cols, rows: instance.term.rows };
  const { handle, pty } = instance.source;
  const call = invoke("claude_code_start", { id: handle, viewport, builtinTools: pty?.builtinTools ?? false, permissionMode: pty?.permissionMode ?? "manual", prompt: pty?.prompt ?? null, channel });
  instance.ready = call.then(
    (launch) => launch,
    (e) => {
      if (instance.channel === channel) drawPty(instance, { kind: "ended", message: String(e), clean: false });
      return null;
    },
  );
}

function start(instance: Instance) {
  if (instance.source.kind === "stream") startStream(instance);
  else if (instance.source.kind === "pty") startPty(instance);
  else startMirror(instance);
}

// The keys not sent yet stay: they go to the terminal they were typed in, shown or not (A-12).
function stop(instance: Instance) {
  if (instance.source.kind === "pty") return;
  stopMirror(instance);
  stopStream(instance);
}

const waiting = new Map<string, () => void>();
function runWaiting() {
  const runs = [...waiting.values()];
  waiting.clear();
  for (const run of runs) run();
}

export function showTerminals(placements: Placement[], focusId: string | null, owner = ORCA_SCREEN) {
  if (!terminalLibsReady()) {
    if (placements.length === 0) {
      waiting.delete(owner);
    } else {
      waiting.set(owner, () => showTerminals(placements, focusId, owner));
      loadTerminalLibs().then(runWaiting, (e) => {
        waiting.clear();
        onError(e);
      });
    }
    return;
  }
  const next = new Set(placements.map((p) => p.id));
  for (const id of [...shown]) {
    if (next.has(id) || owners.get(id) !== owner) continue;
    const gone = instances.get(id);
    shown.delete(id);
    owners.delete(id);
    if (!gone) continue;
    stop(gone);
    gone.host = null;
    gone.el.hidden = true;
    releaseWebgl(gone);
    stash().append(gone.el);
  }
  const fresh: Instance[] = [];
  let moved = false;
  for (const { id, source, host } of placements) {
    let instance = instances.get(id);
    if (!instance) {
      instance = newInstance(source, owner);
      instances.set(id, instance);
    }
    const changed = instance.source.kind !== source.kind;
    if (changed) {
      stop(instance);
      instance.source = source;
      instance.last = null;
    }
    const entering = !shown.has(id);
    if (entering || changed) fresh.push(instance);
    if (source.kind !== "pty" && source.ended !== undefined && source.ended !== instance.ended) {
      if (source.ended) endTerminal(instance, ENDED_LINE);
      else {
        instance.ended = false;
        if (!fresh.includes(instance)) fresh.push(instance);
      }
    }
    shown.add(id);
    owners.set(id, owner);
    instance.owner = owner;
    instance.host = host;
    // Shown again in a new pane: the keys of the old one are not for the new.
    if (instance.el.parentElement !== host) {
      host.append(instance.el);
      host.style.background = termColors()?.background ?? "";
      moved = true;
    }
    instance.el.hidden = false;
    // Shown after a wait in the stash (or just made): the box is in its pane now, so the addon is attached here, before the fit below.
    if (entering && instance.webgl === null) useWebgl(instance);
    if (source.kind !== "pty" && !listening.has(host)) {
      listening.add(host);
      listenForFiles(host, (files) => attach(host, files));
    }
    if (!watched.has(host)) {
      watched.add(host);
      resizes.observe(host);
    }
  }
  const hosts = new Set(shownInstances().flatMap((i) => i.host ?? []));
  for (const host of watched) {
    if (hosts.has(host)) continue;
    watched.delete(host);
    resizes.unobserve(host);
  }
  for (const instance of fresh) {
    if (instance.source.kind === "pty" && instance.ended) restartPty(instance);
    fitInstance(instance);
    start(instance);
  }
  if (moved) fitSoon();
  const focus = focusId === null ? undefined : instances.get(focusId);
  if (focus && shown.has(focusId!) && (focusId !== focusedId || fresh.includes(focus)) && document.activeElement?.closest("#orca-files") === null) focus.term.focus();
  focusedId = focusId;
}

export function isShowing(placement: Placement, owner: string) {
  const instance = instances.get(placement.id);
  return !!instance && shown.has(placement.id) && owners.get(placement.id) === owner && instance.host === placement.host && instance.source.kind === placement.source.kind && !instance.el.hidden;
}

export function hideTerminals(owner = ORCA_SCREEN) {
  waiting.delete(owner);
  if (![...owners.values()].includes(owner)) return;
  showTerminals([], null, owner);
}

function dropTerminal(id: string) {
  const instance = instances.get(id);
  if (!instance) return;
  stop(instance);
  if (instance.source.kind === "pty") {
    instance.channel = null;
    instance.ended = true;
    // After the start has answered: a close that came first would find no process, and the start would then make one nobody ends. It names the start, so a pane of the same id that started since is not ended by it.
    void instance.ready.then((launch) => {
      if (launch !== null) invoke("claude_code_close", { id, launch }).catch(() => {});
    });
  }
  instance.pending = "";
  instance.cancelLink();
  shown.delete(id);
  owners.delete(id);
  releaseWebgl(instance);
  instance.term.dispose();
  instance.el.remove();
  instances.delete(id);
}

// The terminal a pane of A-9 made is that pane's: its session decides, not the list of the screen.
export function pruneTerminals(keep: (id: string, source: TermSource) => boolean) {
  for (const [id, instance] of [...instances]) if (instance.owner === ORCA_SCREEN && !keep(id, instance.source)) dropTerminal(id);
}

export const whenStarted = (id: string) => (instances.get(id)?.ready ?? Promise.resolve(null)).then(() => {});

// One the Orca screen took since stays: it is the screen's to forget.
export function releaseTerminal(id: string, owner: string): boolean {
  const instance = instances.get(id);
  if (!instance || instance.owner !== owner) return false;
  hideTerminals(owner);
  dropTerminal(id);
  return true;
}

// The keys not sent yet stay (A-12): the screen forgets the terminal when its session leaves Orca's list (`pruneTerminals`).
export function giveBackTerminal(id: string, owner: string) {
  hideTerminals(owner);
  const instance = instances.get(id);
  if (instance && instance.owner === owner) instance.owner = ORCA_SCREEN;
}

export function initOrcaTerminal(
  report: (e: unknown) => void,
  openFileLink: (source: TermSource, uri: string) => void,
  openTermPath: (source: TermSource, target: OrcaTermPath, action: TermPathAction) => void = () => {},
) {
  onError = report;
  onFileLink = openFileLink;
  onTermPath = openTermPath;
  document.fonts?.ready.then(fitSoon).catch(() => {});
  darkScheme.addEventListener("change", () => {
    if (themeColors && themeColors.appearance !== "system") return;
    drawLook();
  });
  document.addEventListener("visibilitychange", () => {
    for (const instance of shownInstances()) {
      if (document.hidden) stop(instance);
      else if (instance.host && !instance.host.hidden) start(instance);
    }
  });
}
