// The terminals of the Orca screen (A-8, A-12, A-17): one xterm.js for each tab. The work pane is split into panes (A-17), and the tab selected in each pane is shown, in the host element of its pane; the others wait in `#orca-stash`.
// Every tab is a terminal, a Claude session's or a plain one.
// The pane that hands an item to Orca (A-9) shows the terminal of its session here too: this module is the one place that loads and draws xterm.js. Each screen that shows terminals is an owner (`showTerminals`), and it shows and hides only its own; a terminal that two owners want goes to the one that asked last.
// A saved environment, and this machine's Orca once it is paired with the app (A-12), stream each terminal shown (`orca_stream_terminal`, to the stream of the place of its tab, as every call of the stream is): its screen first, then the bytes it prints. A terminal is sized as Orca's own client sizes it: the snapshot is drawn at Orca's size and then fitted to the pane, and the pane's size (FitAddon's proposal, always) is claimed when it differs;
// `desktop-fit` fits the pane and claims it when Orca has another size, `remote-desktop-fit` and `mobile-fit` give the terminal Orca's size with no fit, and the subscription only registers the pane's size. The size is claimed again with the keys typed and with a change of the pane while the window has the focus (a change of the pane takes it back from `remote-desktop-fit`, never from `mobile-fit`).
// Leaving the tab, the screen or a shown window ends the stream of that terminal (`orca_stream_terminal_close`), and Orca gives it back its own size.
// This machine's Orca has no stream on its socket (it answers `method_not_supported`): without a pairing, or while the stream of the pairing cannot connect, its terminals shown are mirrors: the screen is read every second (`orca_terminal_read`) and drawn again; it has no colors and its size is not sent.
// A terminal of a saved environment that the Orca screen does not stream (A-9 and the session of a child of A-37 show one) is a mirror too, read through Orca's CLI every 2 seconds.
// The keys typed go one send at a time, to the handle of the terminal they were typed in, and the keys typed while a send is on its way go together in the next one.
// Those not sent yet are sent on when the terminal stops showing (another tab, screen or a hidden window), to the terminal they were typed in, and dropped when it goes. Nothing a terminal prints or is typed is kept or logged here.
// A file pasted or dropped on a terminal shown is put in its worktree and its path is typed in that terminal (A-10).
// The font chosen in the settings (A-20) sets the font; Shift+Enter sends a newline for Claude Code's input.
// A URL in the text, or in an OSC 8 link, opens in the default browser with ⌘+click (the left button, no Ctrl or Alt), as in Orca's own terminal; the click on a URL without ⌘ selects as before.
// A program that asks for the clipboard with OSC 52 (Claude Code does, for what is selected while it tracks the mouse) gets it, as in Orca's own terminal: a write is made only from what the terminal prints live, not from a snapshot or a mirror frame drawn again, and a read ("?") is never answered.
// The request comes by the stream, outside a user action, and WKWebView may refuse the write: the latest text is then held, and the next copy event (⌘C or Edit > Copy) puts it in the clipboard when xterm.js has no selection.
// Option+drag selects in xterm.js while a program tracks the mouse (`macOptionClickForcesSelection`, as Orca sets it).
// A pane of Claude Code (A-36, `ts/claude-code.ts`) is a terminal of the kind "pty": tsunagiai runs the process itself in a pseudo terminal, and its output comes by one channel for as long as the pane holds it, shown or not (a hidden pane keeps drawing into its box in the stash).
// Its keys and its size go to Rust (`claude_code_input`, `claude_code_resize`), after the start has answered; the process ends when the pane forgets the terminal (`releaseTerminal`), not when the pane is hidden.
// The colors are those of the theme chosen in the settings (A-14), the light or the dark one by the system's appearance, or the one the settings fix (A-15).
import type { Appearance } from "./bindings/Appearance";
import type { AttachedFile } from "./bindings/AttachedFile";
import type { ClaudeCodeAgent } from "./bindings/ClaudeCodeAgent";
import type { ClaudeCodeEvent } from "./bindings/ClaudeCodeEvent";
import type { OrcaFitMode } from "./bindings/OrcaFitMode";
import type { OrcaTermEvent } from "./bindings/OrcaTermEvent";
import type { OrcaTermPath } from "./bindings/OrcaTermPath";
import type { ClaudeCodePermissionMode } from "./bindings/ClaudeCodePermissionMode";
import type { SkillScreen } from "./bindings/SkillScreen";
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
// A send of typed keys carries at most this many characters (Rust takes 100,000).
const SEND_LIMIT = 50_000;
// The first frame of a mirror clears what the last one drew.
const CLEAR = "\x1b[2J\x1b[3J\x1b[H";
// The line a stream or a mirror writes once when its terminal ended, and what Orca's refusal of keys to such a terminal says (`terminal_not_writable`).
const ENDED_LINE = "\r\n\x1b[2m（ターミナルは終了しました）\x1b[0m";
const NOT_WRITABLE = "terminal_not_writable";
// An OSC 52 request holds at most this many base64 characters, as in Orca's own terminal (128 KiB).
const OSC52_LIMIT = 128 * 1024;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

// Orca's own list (1.4.254): it names SF Mono, which most Macs do not have as a font, so both draw with Menlo there. `ui-monospace` is the real SF Mono in WKWebView, whose cells are wider.
const DEFAULT_FONT = '"SF Mono", Menlo, Monaco, monospace';
const DEFAULT_FONT_SIZE = 13;
// The names xterm.js gives the first 16 colors of the palette.
const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"];

// What a link in the text is: it starts with http:// or https:// and ends before a space, a quote, a bracket, or a full-width punctuation mark or bracket (U+3000 to U+303F and U+FF00 to U+FFEF), so a URL in a Japanese sentence is cut where the sentence goes on.
const URL_REGEX = /(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\^<>`\u3000-\u303f\uff00-\uffef]*[^\s"':,.!?{}|\\^~[\]`()<>\u3000-\u303f\uff00-\uffef]/;

// A link of the file scheme (a URL scheme is not case-sensitive).
const FILE_LINK = /^file:/i;

// URLs on a terminal line (`scheme://...`) are skipped when scanning for plain-text file paths (A-8, #1759).
const SCHEME_URL_REGEX = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'`()[\]{}<>|\u3000-\u303f\uff00-\uffef]*/g;
// Maximal run of characters that may appear in a file path (no spaces, quotes, brackets, colons, backslashes, or full-width punctuation/brackets).
const PATH_TOKEN_REGEX = /[^\s"'`()[\]{}<>|*?;:\\\u3000-\u303f\uff00-\uffef]+/g;
// Trailing sentence punctuation stripped from a path candidate.
const TRAILING_PUNCT = /[.,!~]+$/;
// A single-segment file name (no `/`) must carry a letter-starting extension so plain words and version numbers are skipped.
const SINGLE_FILE_REGEX = /^[^/.][^/]*\.[A-Za-z][A-Za-z0-9_-]{0,15}$/;

// Which action was triggered on a plain-text path in a terminal (A-8, #1759, #1796): right-click menu items (`preview`, `editor`, `outside`) or ⌘+left-click on an HTML path (`browser`).
export type TermPathAction = "preview" | "editor" | "outside" | "browser";

// Turns an absolute POSIX path into a `file://` URI for `orca_link_open`, percent-encoding each segment.
export const pathToFileUri = (path: string) => `file://${path.split("/").map(encodeURIComponent).join("/")}`;

// Extracts a decoded POSIX path from a `file:` URI when its name ends with `.html` or `.htm` (case-insensitive), else null (A-8, #1796).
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

// Where a terminal comes from: the stream of a saved environment or of this machine's paired Orca, a mirror (of this machine, or of a saved environment that is not streamed), or a pseudo terminal that tsunagiai opened itself for Claude Code (`pty`, A-36: `handle` is the id of the pane).
// `path` is the worktree the terminal runs in and `environment` where the terminal's row is (null: this machine), where a file dropped on it is put (A-10); a pty has neither ("" and null) and takes files only when `pty.builtinTools` is true and `pty.attach` is provided (A-51). `attach` of a stream or a mirror saves a dropped or pasted file in the place of `orca_attach_file` (the leader of a formation has no worktree: its files go to its own folder, A-37); a source with neither `path` nor `attach` takes no file.
// `pty` is what a pty is started with: whether Claude Code keeps its own tools, how it asks for a tool ("manual" asks for every tool that writes, "auto" is the calendar pane's, #1074), the saved skill it is given and its first instruction (`prompt`, null for none); `onEnd` is called when its process ends by itself with the exit code 0 (not when it could not start, and not when it ended with an exit code or a signal: the message stays drawn); `attach` saves a dropped or pasted file and returns `AttachedFile`, and `onError` reports attach failures.
// `onGone` is called when a stream or a mirror finds that the terminal left the list of its Orca (the terminal ended): the stream's end, a read that says the terminal is not listed (which also stops the mirror's reads), or a send that Orca refuses as not writable. The last screen stays drawn.
// `ended` is what the list says of a stream or a mirror (A-8): true makes the terminal end, with one line, its reads and its stream stopped and its keys dropped; false after true makes it start again; absent says nothing (a pty has its own).
export interface TermSource {
  kind: "stream" | "mirror" | "pty";
  handle: string;
  path: string;
  environment: string | null;
  attach?: (name: string, data: string) => Promise<AttachedFile>;
  pty?: {
    builtinTools: boolean;
    permissionMode: ClaudeCodePermissionMode;
    agent?: ClaudeCodeAgent;
    skill: { name: string; screen: SkillScreen } | null;
    prompt: string | null;
    onEnd?: () => void;
    attach?: (name: string, data: string) => Promise<AttachedFile>;
    reattach?: boolean;
    onError?: (e: unknown) => void;
  };
  onGone?: () => void;
  ended?: boolean;
}

// A terminal to show: its handle (the id of its screen, which a change of the tab's kind, plain to Claude or back, does not change), where it comes from, and the host element of the pane that holds it.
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
  // The host element of its pane while it is shown, else null (its box waits in the stash).
  host: HTMLElement | null;
  // The owner that showed it last, kept while it waits in the stash: only the Orca screen's own are pruned with the list of Orca.
  owner: string;
  // The channel of its stream, null when it has none: an event of another channel is not drawn.
  channel: { onmessage: (event: never) => void } | null;
  // The number of the showing of its stream: Rust ends a showing only by a close of the same number, whatever order the calls arrive in.
  generation: number;
  // A stream: who holds the size of the terminal in Orca (the mode of the last `size` event, null before one), the size the pane fitted at the last look, and the last size claimed with its time (A-12, "Size").
  fitMode: OrcaFitMode | null;
  pane: PaneSize | null;
  claimed: (PaneSize & { at: number }) | null;
  // The mirror: its timer, the last frame drawn, and a read on its way.
  timer: number | null;
  last: string | null;
  reading: boolean;
  // The keys typed and not sent yet, and a send on its way.
  pending: string;
  sending: boolean;
  // A send failed and none has worked since: the failure is reported once, not at every key typed.
  failing: boolean;
  // The writes on their way that draw a screen again (a snapshot, a mirror frame): an OSC 52 request in them is not made.
  replaying: number;
  // The latest text of an OSC 52 request that the clipboard has not taken yet, and whether its write is queued for the end of the parse.
  copy: string | null;
  copyQueued: boolean;
  // A pty: the answer of its start (the keys and the size wait for it), which is the number of the start that `claude_code_close` takes, or null when it could not start.
  ready: Promise<number | null>;
  // Whether its process has ended or could not start (a pty), or its terminal ended (a stream or a mirror: the list, the end of the stream or a refused send said so): the keys typed are dropped, and it reads nothing.
  ended: boolean;
  // Cancels any debounced terminal-path lookup waiting to fire for this instance.
  cancelLink: () => void;
}

const instances = new Map<string, Instance>();
// The handles of the terminals shown (one for each pane), and the one that last took the focus.
const shown = new Set<string>();
// The owner of each terminal shown: the Orca screen, or a pane of A-9.
const owners = new Map<string, string>();
const ORCA_SCREEN = "orca";
// The owners that show a terminal on the development screen (A-8) or in a popout window of one (A-46): the Orca screen, the modal of A-40 (`ts/orca-peek.ts`) and the popout window (`ts/popout.ts`). A `file:` link opens a file there only, as the editor of that screen is where it goes. The panes of the formations (A-37, `ts/formation.ts` and `ts/formation-flow.ts`) are not among them: a child's terminal has its worktree's `path` for the files dropped on it (A-10), which must not make its links open files in the editor, as they never did.
const DEVELOPMENT_OWNERS = new Set([ORCA_SCREEN, "orca-peek", "orca-popout"]);
let focusedId: string | null = null;
// The host elements that are watched for their size.
const watched = new Set<HTMLElement>();
// The number the last showing of a stream took.
let streamSeq = 0;
// The host elements that take files already.
const listening = new WeakSet<HTMLElement>();
let onError: (e: unknown) => void = () => {};
// What a ⌘+click on a `file:` link does (A-8): the development screen opens the file of the terminal's worktree (`initOrcaTerminal`).
let onFileLink: (source: TermSource, uri: string) => void = () => {};
// What a pick from the right-click menu of a plain-text path does (A-8, #1759).
let onTermPath: (source: TermSource, target: OrcaTermPath, action: TermPathAction) => void = () => {};
// The font chosen in the settings for the terminals (A-20): the family (null is the app's own) and the size.
let chosenFont: { family: string | null; size: number } = { family: null, size: DEFAULT_FONT_SIZE };
// The colors of the theme chosen for each appearance, and which of them is drawn (A-14, A-15); null before they are read.
export type ThemeColors = { light: TerminalColors; dark: TerminalColors; appearance: Appearance };
let themeColors: ThemeColors | null = null;
const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");

// The size of a host element is the size of its pane: a change fits its terminal (the cell size is measured with the font, so the fit is made again once the fonts are there).
const resizes = new ResizeObserver(() => fitSoon());
const stash = () => $("orca-stash");
const shownInstances = () => [...shown].flatMap((id) => instances.get(id) ?? []);

// The colors for the appearance (the system's, unless the settings fix it to light or dark): those of the chosen theme; null when there are none.
const termColors = (): TerminalColors | null => {
  const dark = themeColors && themeColors.appearance !== "system" ? themeColors.appearance === "dark" : darkScheme.matches;
  return (dark ? themeColors?.dark : themeColors?.light) ?? null;
};

// The theme of xterm.js: the app's own colors, with those of the theme over them.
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

// The font and colors of the terminals: the chosen family (if any) before the app's own, and the chosen size.
function termOptions() {
  return { fontFamily: [...(chosenFont.family ? [JSON.stringify(chosenFont.family)] : []), DEFAULT_FONT].join(", "), fontSize: chosenFont.size, fontWeight: "normal", theme: xtermTheme() };
}

// Draws the font and colors in every terminal and in the panes around them.
function drawLook() {
  const options = termOptions();
  for (const { term } of instances.values()) Object.assign(term.options, options);
  for (const { host } of shownInstances()) if (host) host.style.background = termColors()?.background ?? "";
}

// Draws the font chosen in the settings in every terminal (A-20).
export function applyTerminalFont(next: { family: string | null; size: number }) {
  chosenFont = next;
  drawLook();
  // The size of a cell changed with the font: the terminals shown fit their panes again.
  fitSoon();
}

// Draws the theme chosen in the settings (A-14, A-15) in every terminal (null: the app's own).
export function applyTerminalTheme(next: ThemeColors | null) {
  themeColors = next;
  drawLook();
}

// The text an OSC 52 request (the data after `52;`: the target, `;`, base64 of UTF-8) asks to put in the clipboard.
// null when it is not a write to the clipboard (the target is not `c` or empty, a read, an empty text, too long, not base64).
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

// Writes the latest OSC 52 text of the terminal to the clipboard once the parse is over, so requests of one chunk write only the last (as Orca's own terminal does).
// A refused write says nothing and leaves the text held for the copy event.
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

// Draws `data` as a screen drawn again: an OSC 52 request in it is not made.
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

// Draws the terminal with the WebGL renderer, after `term.open`. When the GPU takes the context away, or WebGL2 is not there at all, the addon is let go and xterm.js draws with its DOM renderer again.
// The E2E build keeps the DOM renderer, because its specs read the text of `.xterm-rows`; only e2e/fixtures.js sets `__e2e_timers__` (even when empty), and a spec that wants WebGL sets `__e2e_webgl__`.
function useWebgl(term: XTerm) {
  if ("__e2e_timers__" in window && !window.__e2e_webgl__) return;
  try {
    const webgl = new WebglAddon.WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
  } catch {
    // No WebGL2: the DOM renderer, which `term.open` set up, stays.
  }
}

// The 1-based cell range of one UTF-16 code unit of a terminal line, so wrapped and wide characters map back to exact xterm.js coordinates.
type TermCell = { startX: number; endX: number; y: number };
// A candidate path of a terminal line: its text and the cells of its first and last character.
type PathSpan = { text: string; from: TermCell; to: TermCell };
// A logical line with the 0-based buffer index of its first and last row.
type LogicalLine = { text: string; cells: TermCell[]; first: number; last: number };

// Collects the logical line containing the 1-based `bufferLineNumber` (joining `isWrapped` lines above and below), along with the 1-based cell range of each UTF-16 code unit so wrapped and wide characters map back to exact xterm.js coordinates (A-8, #1759).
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
// Collects up to `HARD_WRAP_REACH` indented logical lines on each side of the one at `line`, joins them with the indent and the trailing spaces dropped, and returns the candidate paths that run over a join and have a `/`, if they touch the row `bufferLineNumber`.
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

// Extracts candidate file paths from a logical terminal line, ignoring URLs (`scheme://...`) and stripping trailing sentence punctuation.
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

// Short-lived cache of `orca_term_path` answers keyed by `(environment, path, text)` so repeated hover over the same line reuses the answer without another IPC or remote RPC.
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

// Opens the right-click menu for a resolved file path in a terminal (A-8, #1759).
function openPathMenu(anchor: HTMLElement, source: TermSource, target: OrcaTermPath, at: { x: number; y: number }) {
  const row = (label: string, icon: string, action: TermPathAction): MenuItem => ({
    label,
    color: "var(--accent)",
    icon,
    current: false,
    pick: () => onTermPath(source, target, action),
  });
  const items =
    target.kind === "outside"
      ? [row("既定のアプリで開く", OPEN_SVG, "outside")]
      : target.html
        ? [row("プレビューで開く", EYE_SVG, "preview"), row("エディタで開く", FILE_SVG, "editor")]
        : [row("エディタで開く", FILE_SVG, "editor")];
  openMenu(anchor, items, { at });
}

function newInstance(source: TermSource, owner: string): Instance {
  const el = document.createElement("div");
  el.className = "orca-term-box";
  el.hidden = true;
  stash().append(el);
  // The click on a link: only ⌘ with the left button opens it, and the selection goes. A `file:` link of a terminal that has a worktree and is shown on the development screen goes to that screen (A-8, `DEVELOPMENT_OWNERS`); any other link, a `file:` link of a terminal of another screen (the database screen's, say) included, goes to Rust, which opens http and https URLs and refuses the others (an OSC 8 link may name any: xterm.js drops a non-http one before this unless `allowNonHttpProtocols` is set, as Orca sets it).
  const open = (event: MouseEvent, uri: string) => {
    if (!event.metaKey || event.ctrlKey || event.altKey || event.button !== 0) return;
    if (FILE_LINK.test(uri) && instance.source.path !== "" && DEVELOPMENT_OWNERS.has(instance.owner)) onFileLink(instance.source, uri);
    else invoke("orca_open_url", { url: uri }).catch(onError);
    term.clearSelection();
  };
  // The URL is the tooltip of the box while the pointer is over a link.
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
  // An emoji or a CJK character takes the cells Unicode 11 gives it, as Orca's own terminal counts them.
  term.loadAddon(new Unicode11Addon.Unicode11Addon());
  term.unicode.activeVersion = "11";
  term.loadAddon(new WebLinksAddon.WebLinksAddon(open, { hover, leave, urlRegex: URL_REGEX }));
  // Plain-text file paths on the development screen (A-8, #1759): candidates verified via `orca_term_path` get xterm's underline decoration on hover and open a context menu on right-click.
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
              if (!event.metaKey || event.ctrlKey || event.altKey || event.button !== 0 || !hit.html) return;
              if (instance.source.path === "" || !DEVELOPMENT_OWNERS.has(instance.owner)) return;
              onTermPath(instance.source, hit, "browser");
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
  useWebgl(term);
  const instance: Instance = { term, fit, el, source, host: null, owner, channel: null, generation: 0, fitMode: null, pane: null, claimed: null, timer: null, last: null, reading: false, pending: "", sending: false, failing: false, replaying: 0, copy: null, copyQueued: false, ready: Promise.resolve(null), ended: false, cancelLink: cancelPendingLink };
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

// Takes `size` for the terminal of a stream (`terminal.updateViewport` with the claim): Orca then gives the terminal the size of this pane.
function claimPane(instance: Instance, size: PaneSize) {
  const last = instance.claimed;
  const now = Date.now();
  if (last && last.cols === size.cols && last.rows === size.rows && now - last.at < CLAIM_REPEAT_MS) return;
  instance.claimed = { ...size, at: now };
  invoke("orca_stream_viewport", { environment: instance.source.environment, handle: instance.source.handle, viewport: size }).catch(() => {});
}

// Fits a terminal of a stream to its pane and, when `was` (the size Orca has the terminal at) is another size, claims the pane's size: after a snapshot and after `desktop-fit`, as Orca's own client does.
function fitAndClaim(instance: Instance, was: PaneSize | null) {
  const size = paneSize(instance);
  if (!size || instance.channel === null) return;
  instance.pane = size;
  instance.fit.fit();
  if (was && (was.cols !== size.cols || was.rows !== size.rows)) claimPane(instance, size);
}

// A terminal of a stream follows its pane, except while Orca holds its size for a phone (`mobile-fit`) or another desktop's window (`remote-desktop-fit`): it then stays at Orca's size,
// and only a change of the pane while this window has the focus takes the size back (`remote-desktop-fit`), at the pane's size, as Orca's own client does; `mobile-fit` is never taken.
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

// Fits a shown terminal to its pane, and tells the process or the stream the new size.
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

// ---- the keys ----

// The terminal of a stream or a mirror ended: its reads and its stream stop, the keys not sent are dropped, and `line` is written once (none when its own line is drawn). It does nothing for a terminal that ended already, so the line is never written twice.
function endTerminal(instance: Instance, line: string | null) {
  if (instance.ended) return;
  instance.ended = true;
  instance.pending = "";
  stop(instance);
  if (line !== null) instance.term.write(line);
}

async function sendKeys(instance: Instance) {
  // A terminal that ended takes no key: they are dropped, and no failure is made of them.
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
  // What was typed meanwhile goes next, also when the terminal is no longer shown; a mirror still shown reads the frame that shows the effect soon.
  sendKeys(instance);
  if (instance.source.kind === "mirror") setTimeout(() => instance.timer !== null && readFrame(instance), 150);
}

// ---- files (A-10) ----

// The texts of the files in order, the neighbours that go the same way (`bracketed`) joined into one.
function runsOf(files: { text: string; bracketed: boolean }[]) {
  const runs: { text: string; bracketed: boolean }[] = [];
  for (const f of files) {
    const last = runs[runs.length - 1];
    if (last && last.bracketed === f.bracketed) last.text += f.text;
    else runs.push({ text: f.text, bracketed: f.bracketed });
  }
  return runs;
}

// Puts the files pasted or dropped on the terminal shown (in its worktree for Orca, via `attach` of its source for the leader of a formation, or via `pty.attach` for a plugin pane, A-10 / A-37 / A-51) and types their paths in it. A file that cannot be read is refused with the message.
async function attach(host: HTMLElement, files: File[]) {
  const instance = shownInstances().find((i) => i.host === host);
  if (!instance) return;
  const ptyAttach = instance.source.kind === "pty" && instance.source.pty?.builtinTools ? instance.source.pty.attach : undefined;
  if (instance.source.kind === "pty" && !ptyAttach) return;
  const sourceAttach = instance.source.kind === "pty" ? undefined : instance.source.attach;
  const report = instance.source.kind === "pty" ? (instance.source.pty?.onError ?? onError) : onError;
  const read = await readFiles(files);
  if (read.message !== null) report(read.message);
  if (!read.files.length) return;
  try {
    const attached: AttachedFile[] = [];
    const put = ptyAttach ?? sourceAttach;
    if (put) {
      for (const a of read.files) attached.push(await put(a.name, a.url.slice(a.url.indexOf(",") + 1)));
    } else {
      attached.push(...(await uploadAttachments(read.files, instance.source.path, instance.source.environment)));
    }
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
    report(e);
  }
}

// ---- the mirror (this machine, or a saved environment that is not streamed) ----

// What a read says (`check_terminal` of orca.rs) when the list of its Orca has no such terminal.
const NOT_LISTED = "宛先のターミナルは終了したか、見つかりません";

// The saved environment a mirror reads and types into; this machine's is left out.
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
    // The tab goes when the list says the terminal is gone; a read that fails is tried again, except that a terminal the list does not have is not read any more.
    if (instance.source.onGone && String(e).includes(NOT_LISTED)) {
      stopMirror(instance);
      instance.source.onGone();
    }
  } finally {
    instance.reading = false;
  }
}

function startMirror(instance: Instance) {
  // A hidden window reads nothing; it starts again when the window is shown (`initOrcaTerminal`). A terminal that ended is read no more.
  if (instance.timer !== null || document.hidden || instance.ended) return;
  readFrame(instance);
  instance.timer = window.setInterval(() => readFrame(instance), instance.source.environment === null ? periodMs("orcaMirror", MIRROR_MS) : MIRROR_ENV_MS);
}

function stopMirror(instance: Instance) {
  if (instance.timer !== null) clearInterval(instance.timer);
  instance.timer = null;
}

// ---- the stream (a saved environment, or this machine's paired Orca) ----

function drawEvent(instance: Instance, event: OrcaTermEvent) {
  const term = instance.term;
  if (event.kind === "snapshot") {
    // The screen now replaces everything drawn before (a resubscription after a lost connection sends it again).
    term.reset();
    instance.copy = null;
    const was = event.cols && event.rows ? { cols: event.cols, rows: event.rows } : null;
    if (was) term.resize(was.cols, was.rows);
    // Drawn at Orca's size; then the terminal is fitted to the pane, and its size claimed when the pane is another (unless the showing ended meanwhile).
    const generation = instance.generation;
    writeAgain(instance, event.data, () => {
      if (instance.generation === generation) fitAndClaim(instance, was);
    });
  } else if (event.kind === "output") {
    term.write(event.data);
  } else if (event.kind === "size") {
    // `remote-desktop-fit` and `mobile-fit`: the terminal takes Orca's size and is not fitted again. `desktop-fit` (its sizes may be 0): the terminal is fitted to the pane, and the pane's size is claimed when Orca has another.
    instance.fitMode = event.mode;
    if (event.mode === "desktop-fit") fitAndClaim(instance, event);
    else term.resize(event.cols, event.rows);
  } else {
    // The end of the stream is the end of the terminal: its own line is the one written, and the screen is told.
    endTerminal(instance, `\r\n\x1b[2m（ターミナルとのつながりが終わりました${event.message ? `: ${event.message}` : ""}）\x1b[0m`);
    instance.source.onGone?.();
  }
}

// Subscribes the stream of a shown terminal, with its pane's size (which the subscription only registers: the size is taken by a claim, A-12).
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

// ---- the pseudo terminal of Claude Code (A-36) ----

function drawPty(instance: Instance, event: ClaudeCodeEvent) {
  if (event.kind === "output") {
    instance.term.write(event.data);
  } else {
    instance.ended = true;
    instance.term.write(`\r\n\x1b[2m${event.message}\x1b[0m`);
  }
}

// A pty whose process ended, or could not start, and that is shown again begins anew: its screen is cleared and `startPty` starts a process (a hide and a show of a living one starts nothing).
function restartPty(instance: Instance) {
  instance.channel = null;
  instance.ended = false;
  if (instance.source.pty) instance.source.pty.reattach = false;
  instance.term.reset();
}

// Starts the process of a pty terminal, once: it goes on while the pane is hidden, so a show after a hide starts nothing. A start that fails draws its message in the terminal.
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
  const reattach = Boolean(pty?.reattach);
  if (pty) pty.reattach = false;
  const call = reattach
    ? invoke("claude_code_attach", { id: handle, viewport, channel })
    : invoke("claude_code_start", { id: handle, viewport, builtinTools: pty?.builtinTools ?? false, permissionMode: pty?.permissionMode ?? "manual", agent: pty?.agent ?? "claude", skill: pty?.skill ?? null, prompt: pty?.prompt ?? null, channel });
  instance.ready = call.then(
    (launch) => launch,
    (e) => {
      if (instance.channel === channel) drawPty(instance, { kind: "ended", message: String(e), clean: false });
      return null;
    },
  );
}

// Starts what a shown terminal needs: its stream, its mirror's reads, or its process.
function start(instance: Instance) {
  if (instance.source.kind === "stream") startStream(instance);
  else if (instance.source.kind === "pty") startPty(instance);
  else startMirror(instance);
}

// Stops the reads or the stream of a terminal. The keys not sent yet stay: they go to the terminal they were typed in, shown or not (A-12). A pty has nothing to stop: its process goes with the terminal (`dropTerminal`).
function stop(instance: Instance) {
  if (instance.source.kind === "pty") return;
  stopMirror(instance);
  stopStream(instance);
}

// ---- showing ----

// The last `showTerminals` of each owner that came before xterm.js was read.
const waiting = new Map<string, () => void>();
function runWaiting() {
  const runs = [...waiting.values()];
  waiting.clear();
  for (const run of runs) run();
}

// Shows the terminals of `placements` (the handle, where it comes from, and the host element of its pane) and hides the others of the same `owner`. A terminal is made when it is first shown.
// `focusId` is the handle of the terminal of the pane that has the focus: its terminal takes the keyboard when it is new or when it just became the focused one.
export function showTerminals(placements: Placement[], focusId: string | null, owner = ORCA_SCREEN) {
  // xterm.js is read the first time a terminal is wanted; the last ask of each owner is run once it is there.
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
    // The terminal now comes the other way (the Orca screen began or stopped streaming its environment): the reads or the stream end, and the other way starts.
    const changed = instance.source.kind !== source.kind;
    if (changed) {
      stop(instance);
      instance.source = source;
      instance.last = null;
    }
    if (!shown.has(id) || changed) fresh.push(instance);
    // What the list says of a stream or a mirror: it ended (one line, and nothing is read or typed), or it lives again (it starts again).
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
    if ((source.kind !== "pty" || (source.pty?.builtinTools && source.pty.attach !== undefined)) && !listening.has(host)) {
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
  // A terminal that moved to another pane is fitted to it once the pane has its size.
  if (moved) fitSoon();
  const focus = focusId === null ? undefined : instances.get(focusId);
  if (focus && shown.has(focusId!) && (focusId !== focusedId || fresh.includes(focus))) focus.term.focus();
  focusedId = focusId;
}

// Whether `owner` shows the terminal of `placement` as it is asked for: the same handle, kind of source and host element, so showing it again would change nothing.
export function isShowing(placement: Placement, owner: string) {
  const instance = instances.get(placement.id);
  return !!instance && shown.has(placement.id) && owners.get(placement.id) === owner && instance.host === placement.host && instance.source.kind === placement.source.kind && !instance.el.hidden;
}

// Hides every terminal of `owner` and stops their reads and streams (another screen, or no tab shows).
export function hideTerminals(owner = ORCA_SCREEN) {
  waiting.delete(owner);
  if (![...owners.values()].includes(owner)) return;
  showTerminals([], null, owner);
}

// Forgets the terminal of the handle `id` (its tab is gone).
function dropTerminal(id: string) {
  const instance = instances.get(id);
  if (!instance) return;
  stop(instance);
  if (instance.source.kind === "pty") {
    // The pane forgot it: its process ends, and nothing it prints is drawn.
    instance.channel = null;
    instance.ended = true;
    // After the start has answered: a close that came first would find no process, and the start would then make one nobody ends. It names the start, so a pane of the same id that started since is not ended by it.
    void instance.ready.then((launch) => {
      if (launch !== null) invoke("claude_code_close", { id, launch }).catch(() => {});
    });
  }
  // The terminal left Orca's list: the keys not sent yet have nowhere to go.
  instance.pending = "";
  instance.cancelLink();
  shown.delete(id);
  owners.delete(id);
  instance.term.dispose();
  instance.el.remove();
  instances.delete(id);
}

// Forgets every terminal of the Orca screen whose handle and source `keep` does not accept (the sessions that left Orca's list, or the target changed). The terminal a pane of A-9 made is that pane's: its session decides, not the list of the screen.
export function pruneTerminals(keep: (id: string, source: TermSource) => boolean) {
  for (const [id, instance] of [...instances]) if (instance.owner === ORCA_SCREEN && !keep(id, instance.source)) dropTerminal(id);
}

// Resolves when the start of the process of the pty terminal `id` has answered (at once when it has none).
export const whenStarted = (id: string) => (instances.get(id)?.ready ?? Promise.resolve(null)).then(() => {});

// Forgets the terminal of the handle `id` that the pane `owner` made (its session was forgotten, or the pane shows another). One the Orca screen took since stays: it is the screen's to forget.
export function releaseTerminal(id: string, owner: string): boolean {
  const instance = instances.get(id);
  if (!instance || instance.owner !== owner) return false;
  hideTerminals(owner);
  dropTerminal(id);
  return true;
}

// Gives the terminal of the handle `id` that the pane `owner` showed back to the Orca screen, hidden, and hides what `owner` waits to show. The keys not sent yet stay (A-12): the screen forgets the terminal when its session leaves Orca's list (`pruneTerminals`).
export function giveBackTerminal(id: string, owner: string) {
  hideTerminals(owner);
  const instance = instances.get(id);
  if (instance && instance.owner === owner) instance.owner = ORCA_SCREEN;
}

// `report` is what a failed send of typed keys does (the screen shows the message), `openFileLink` what a ⌘+click on a `file:` link does, and `openTermPath` what a pick from the right-click menu of a plain-text path does (A-8, #1759).
export function initOrcaTerminal(
  report: (e: unknown) => void,
  openFileLink: (source: TermSource, uri: string) => void,
  openTermPath: (source: TermSource, target: OrcaTermPath, action: TermPathAction) => void = () => {},
) {
  onError = report;
  onFileLink = openFileLink;
  onTermPath = openTermPath;
  document.fonts?.ready.then(fitSoon).catch(() => {});
  // The system's appearance picks the light or the dark colors (unless the settings fix it, then a change of it draws nothing new).
  darkScheme.addEventListener("change", () => {
    if (themeColors && themeColors.appearance !== "system") return;
    drawLook();
  });
  // A hidden window stops the reads and the streams; shown again, the terminals that are shown start again (a stream sends its screen anew).
  document.addEventListener("visibilitychange", () => {
    for (const instance of shownInstances()) {
      if (document.hidden) stop(instance);
      else if (instance.host && !instance.host.hidden) start(instance);
    }
  });
}
