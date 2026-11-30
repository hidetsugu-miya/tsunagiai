// The file tree and the editors of the Plugins (A-51, #1537) and Skills (A-32, #1698) tabs of the settings screen: at the right the tree of the selected folder (`plugin_files` / `skill_files`), and, in the middle beside the agent tabs, an editor tab for each file that a double press opened (`plugin_file_read`/`write` or `skill_file_read`/`write`).
// The tree: the folders first, then the files, by name, as Rust lists them; a folder is opened and closed by a press and read when it is opened. The head shows the folder (`path`) and a button that reads the tree and the open files again.
// The editor is CodeMirror 6 as the Orca screen's (A-18; the same `TsunagiaiCodeMirror`, read when the first file is opened): the text is saved with Cmd+S (Ctrl+S) while the editor's tab is shown, never by itself, with the signature of the text that was read, and Rust writes only if the disk still holds it. A refusal (the file changed on the disk, is gone or is no UTF-8 now) writes nothing, is said on a card, and leaves the typing in the editor.
// While the panel is shown the tree and the open files of the item selected are read again every POLL_MS and when the window gets the focus back, because the agent of a tab writes the files too: an open file with typing that is not saved, or that is being saved, is never replaced, and a file read again with another signature is put in with the caret, the scroll and the folds kept. A read of that kind that fails says nothing.
// The editors are kept in memory only, by folder and file; an item that left the folder takes its editors and its tree with it (`dropItem`).
import type { OrcaFileText } from "./bindings/OrcaFileText";
import type { OrcaSaved } from "./bindings/OrcaSaved";
import type { Plugin } from "./bindings/Plugin";
import type { PluginEntry } from "./bindings/PluginEntry";
import { $, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { CHEVRON_SVG, FILE_SVG, FOLDER_SVG, RELOAD_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { loadCodeMirror } from "./vendor-load.js";

// How often the panel reads the tree and the open files again while it is shown.
const POLL_MS = 3000;

// What the heading of an editor says of the save.
type Save = "idle" | "dirty" | "saving" | "saved" | "changed" | "missing" | "not-utf8" | "error";

const SAVE_LABELS: Record<Save, string> = {
  idle: "",
  dirty: "未保存",
  saving: "保存中",
  saved: "保存しました",
  changed: "ディスクのファイルが変わっています",
  missing: "ファイルが見つかりません",
  "not-utf8": "ディスクのファイルが UTF-8 ではなくなっています",
  error: "保存できません",
};

// The states of a save that the disk refused: the typing is not saved and a save sends the same signature again, so a tab in one of them is closed without saving.
const REFUSED: Save[] = ["changed", "missing", "not-utf8", "error"];

interface Editor {
  folder: string;
  relative: string;
  el: HTMLElement;
  state: HTMLElement;
  body: HTMLElement;
  cm: CodeMirrorEditor | null;
  // What the disk held when the file was read or last saved.
  signature: string;
  crlf: boolean;
  read: "loading" | "ready" | "failed";
  save: Save;
  // Typing that is not on the disk.
  dirty: boolean;
  writing: Promise<boolean> | null;
  // Focus the text when it is first shown.
  wantFocus: boolean;
}

// The tree of an item: the entries of each folder read (by the folder's path from the item's folder, "" for the item's own), the folders that are open, and the file selected.
interface Tree {
  dirs: Map<string, PluginEntry[]>;
  expanded: Set<string>;
  selected: string | null;
}

export interface WorkspaceItem {
  folder: string;
  path: string;
}

export interface WorkspaceFilesHandlers {
  open: (folder: string, relative: string) => void;
  changed: () => void;
  failed: (folder: string, relative: string) => void;
}

export interface WorkspaceFilesConfig {
  source: string;
  ids: {
    files: string;
    headPath: string;
    reload: string;
    tree: string;
    term: string;
    editors: string;
  };
  listFiles: (folder: string, dir: string) => Promise<PluginEntry[]>;
  readFile: (folder: string, path: string, known?: string) => Promise<OrcaFileText>;
  writeFile: (folder: string, path: string, content: string, crlf: boolean, signature: string) => Promise<OrcaSaved>;
}

const keyOf = (folder: string, relative: string) => `${folder}/${relative}`;
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function icon(svg: string) {
  const node = tag("span", "plugin-file-ic");
  node.innerHTML = svg;
  return node;
}

function sameEntries(old: PluginEntry[] | undefined, now: PluginEntry[]) {
  return old !== undefined && old.length === now.length && old.every((entry, i) => entry.name === now[i].name && entry.folder === now[i].folder);
}

// The arrow of a line that can be folded, as the editor of the Orca screen draws it.
function foldMarker(open: boolean): HTMLElement {
  const mark = tag("span", open ? "plugin-fold open" : "plugin-fold");
  mark.innerHTML = CHEVRON_SVG;
  return mark;
}

export function createWorkspaceFiles(config: WorkspaceFilesConfig) {
  let on: WorkspaceFilesHandlers = { open: () => {}, changed: () => {}, failed: () => {} };
  const editors = new Map<string, Editor>();
  const trees = new Map<string, Tree>();
  // The item whose tree is shown, and its head.
  let current: WorkspaceItem | null = null;
  let timer: number | null = null;
  // The editor that is shown: Command and S anywhere in the settings saves it.
  let shownEditor: Editor | null = null;

  // ---- the tree ----

  function treeOf(folder: string): Tree {
    let tree = trees.get(folder);
    if (!tree) {
      tree = { dirs: new Map(), expanded: new Set(), selected: null };
      trees.set(folder, tree);
    }
    return tree;
  }

  function row(folder: string, tree: Tree, entry: PluginEntry, relative: string, depth: number) {
    const button = tag("button", "plugin-file");
    button.type = "button";
    button.dataset.path = relative;
    button.dataset.kind = entry.folder ? "dir" : "file";
    button.dataset.selected = String(tree.selected === relative);
    button.style.setProperty("--depth", String(depth));
    const mark = tag("span", "plugin-file-mark");
    mark.innerHTML = CHEVRON_SVG;
    button.append(mark, icon(entry.folder ? FOLDER_SVG : FILE_SVG), tag("span", "plugin-file-name", entry.name));
    if (entry.folder) {
      button.setAttribute("aria-expanded", String(tree.expanded.has(relative)));
      button.onclick = () => toggle(folder, relative);
    } else {
      button.dataset.open = String(editors.has(keyOf(folder, relative)));
      // A file opens on a double press (or Enter), so a single press only selects it.
      button.onclick = () => {
        button.focus({ preventScroll: true });
        tree.selected = relative;
        draw();
      };
      button.ondblclick = () => on.open(folder, relative);
      button.onkeydown = (e) => {
        if (e.key === "Enter") on.open(folder, relative);
      };
    }
    return button;
  }

  // Draws the tree of the item shown: the entries of each folder that is open, under it.
  function draw() {
    const tree = current === null ? undefined : trees.get(current.folder);
    const rows: HTMLElement[] = [];
    const walk = (dir: string, depth: number) => {
      if (current === null || tree === undefined) return;
      for (const entry of tree.dirs.get(dir) ?? []) {
        const relative = dir === "" ? entry.name : `${dir}/${entry.name}`;
        rows.push(row(current.folder, tree, entry, relative, depth));
        if (entry.folder && tree.expanded.has(relative)) walk(relative, depth + 1);
      }
    };
    walk("", 0);
    $(config.ids.headPath).textContent = current?.path ?? "";
    $<HTMLButtonElement>(config.ids.reload).disabled = current === null;
    $(config.ids.tree).replaceChildren(...rows);
  }

  // Opens or closes the folder `relative`; one that is opened is read first.
  function toggle(folder: string, relative: string) {
    const tree = treeOf(folder);
    if (tree.expanded.delete(relative)) return draw();
    tree.expanded.add(relative);
    draw();
    void readTree(folder, true, [relative]);
  }

  // Reads the entries of `dirs` (the item's own folder and each folder that is open, unless given) and draws them. `say`: a failure is said on a card (the owner pressed something); the clock and the focus say nothing, and a folder that cannot be read any more is closed.
  async function readTree(folder: string, say: boolean, dirs: string[] = ["", ...treeOf(folder).expanded]) {
    const tree = treeOf(folder);
    const answers = await Promise.all(
      dirs.map((dir) =>
        config.listFiles(folder, dir).then(
          (entries) => ({ dir, entries }),
          (e: unknown) => ({ dir, entries: null, error: e }),
        ),
      ),
    );
    if (trees.get(folder) !== tree) return;
    // The tree is drawn again only when a name or a kind changed, so the clock does not rebuild it (and drop the focus of a row) every few seconds.
    let changed = false;
    for (const answer of answers) {
      if (answer.entries !== null) {
        if (!sameEntries(tree.dirs.get(answer.dir), answer.entries)) changed = true;
        tree.dirs.set(answer.dir, answer.entries);
        continue;
      }
      if (answer.dir !== "") {
        changed = true;
        tree.expanded.delete(answer.dir);
        tree.dirs.delete(answer.dir);
      }
      if (say) showFailure(config.source, answer.error);
    }
    if (changed && current?.folder === folder) draw();
  }

  // Shows the tree of `item` (none: no tree). The tree is read when another item comes, and again by `reread`.
  function showTree(item: WorkspaceItem | null) {
    const changed = current?.folder !== item?.folder;
    current = item;
    draw();
    if (item !== null && changed) void readTree(item.folder, true);
  }

  // The item left the folder: its tree and its editors go; typing that was not saved goes with them, and a card says which.
  function dropItem(folder: string) {
    trees.delete(folder);
    for (const [key, ed] of [...editors]) {
      if (ed.folder !== folder) continue;
      if (ed.dirty) showFailure(config.source, `保存していない変更を破棄しました: ${ed.folder}/${ed.relative}`);
      ed.cm?.destroy();
      ed.el.remove();
      editors.delete(key);
    }
    if (current?.folder === folder) {
      current = null;
      draw();
    }
  }

  // ---- the editors ----

  function setSave(ed: Editor, save: Save) {
    ed.save = save;
    ed.state.textContent = SAVE_LABELS[save];
    ed.state.dataset.state = save;
  }

  const hasEditor = (folder: string, relative: string) => editors.has(keyOf(folder, relative));

  // Whether the file has typing that is not on the disk (its tab is marked).
  const isDirty = (folder: string, relative: string) => editors.get(keyOf(folder, relative))?.dirty ?? false;

  // Makes the editor of the file, hidden, and reads the file into it; one that is open is left as it is. A file that cannot be read says so on a card and is given back to the tabs (`failed`).
  function openEditor(folder: string, relative: string) {
    const key = keyOf(folder, relative);
    if (editors.has(key)) return;
    const el = tag("div", "plugin-edit");
    el.hidden = true;
    const head = tag("div", "plugin-edit-head");
    const state = tag("span", "plugin-edit-state");
    const body = tag("div", "plugin-edit-body");
    head.append(tag("span", "plugin-edit-path", relative), state);
    el.append(head, body);
    const ed: Editor = { folder, relative, el, state, body, cm: null, signature: "", crlf: false, read: "loading", save: "idle", dirty: false, writing: null, wantFocus: true };
    editors.set(key, ed);
    $(config.ids.editors).append(el);
    draw();
    void load(ed);
  }

  async function load(ed: Editor) {
    try {
      // CodeMirror is read the first time a file is opened, beside the read of the file.
      const [text] = await Promise.all([config.readFile(ed.folder, ed.relative), loadCodeMirror()]);
      if (editors.get(keyOf(ed.folder, ed.relative)) !== ed) return;
      ed.signature = text.signature;
      ed.crlf = text.crlf;
      ed.cm = TsunagiaiCodeMirror.create(ed.body, {
        text: text.content,
        language: text.language,
        readOnly: false,
        label: ed.relative,
        marker: foldMarker,
        onChange: () => {
          if (!ed.dirty) {
            ed.dirty = true;
            on.changed();
          }
          setSave(ed, "dirty");
        },
      });
      ed.read = "ready";
      focusIfWanted(ed);
    } catch (e) {
      if (editors.get(keyOf(ed.folder, ed.relative)) !== ed) return;
      ed.read = "failed";
      showFailure(config.source, textOf(e));
      ed.cm?.destroy();
      ed.el.remove();
      editors.delete(keyOf(ed.folder, ed.relative));
      on.failed(ed.folder, ed.relative);
    }
  }

  function focusIfWanted(ed: Editor) {
    if (!ed.wantFocus || !ed.cm || ed.el.hidden) return;
    ed.wantFocus = false;
    ed.cm.focus();
  }

  // Shows the editor of one file and hides the others (none: all are hidden, and so is the place of the editors).
  function showEditor(folder: string | null, relative: string | null) {
    shownEditor = null;
    for (const ed of editors.values()) {
      const match = folder !== null && ed.folder === folder && ed.relative === relative;
      ed.el.hidden = !match;
      if (match) {
        shownEditor = ed;
        focusIfWanted(ed);
      }
    }
    $(config.ids.editors).hidden = shownEditor === null;
  }

  // Saves the text now, once at a time (a call while a save is on its way waits for it). True when nothing is left unsaved: the text is on the disk, or there was none to save. A refusal writes nothing, is said on a card and leaves the typing in the editor.
  async function save(ed: Editor): Promise<boolean> {
    if (ed.writing) await ed.writing;
    if (!ed.dirty || !ed.cm || ed.read !== "ready") return !ed.dirty;
    const writing = write(ed, ed.cm.text());
    ed.writing = writing;
    const done = await writing;
    ed.writing = null;
    on.changed();
    return done;
  }

  async function write(ed: Editor, sent: string): Promise<boolean> {
    setSave(ed, "saving");
    try {
      const saved = await config.writeFile(ed.folder, ed.relative, sent, ed.crlf, ed.signature);
      if (saved.state !== "saved") {
        setSave(ed, saved.state);
        showFailure(config.source, `${ed.relative}: ${SAVE_LABELS[saved.state]}`);
        return false;
      }
      ed.signature = saved.signature;
      // Typing that came in while the save was on its way is still not on the disk.
      if (ed.cm?.text() === sent) {
        ed.dirty = false;
        setSave(ed, "saved");
      } else {
        setSave(ed, "dirty");
      }
      return true;
    } catch (e) {
      setSave(ed, "error");
      showFailure(config.source, textOf(e));
      return false;
    }
  }

  // Closes the editor of the file. Typing is saved first; when that fails the editor stays (false), and the next close gives the typing up, as does a close after the disk refused a save: the card has told the owner already.
  async function closeEditor(folder: string, relative: string): Promise<boolean> {
    const key = keyOf(folder, relative);
    const ed = editors.get(key);
    if (!ed) return true;
    if (ed.dirty && !REFUSED.includes(ed.save) && !(await save(ed))) return false;
    if (editors.get(key) !== ed) return true;
    ed.cm?.destroy();
    ed.el.remove();
    editors.delete(key);
    draw();
    return true;
  }

  // Reads the file again for an editor with no typing: a text that differs from what was read replaces the editor's, which keeps its caret, scroll and folds and records no step of the history.
  async function reread(ed: Editor) {
    if (ed.read !== "ready" || ed.dirty || ed.writing) return;
    let text: OrcaFileText;
    try {
      // The signature that the editor holds: a file that still has it comes back with no text.
      text = await config.readFile(ed.folder, ed.relative, ed.signature);
    } catch {
      return;
    }
    if (editors.get(keyOf(ed.folder, ed.relative)) !== ed || ed.dirty || ed.writing || !ed.cm || text.signature === ed.signature) return;
    ed.signature = text.signature;
    ed.crlf = text.crlf;
    ed.cm.replace(text.content);
  }

  // Reads the tree and the open files of the item shown again (the clock, the focus of the window, a tab shown again, the button of the head). `say`: a failure of the tree is said on a card.
  function rereadFiles(say = false) {
    if (current === null) return;
    const folder = current.folder;
    void readTree(folder, say);
    for (const ed of editors.values()) if (ed.folder === folder) void reread(ed);
  }

  // The panel is shown (true) or not: the clock that reads the files again runs only while it is.
  function watchFiles(shown: boolean) {
    if (shown && timer === null) timer = window.setInterval(() => rereadFiles(), POLL_MS);
    if (!shown && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function init(handlers: WorkspaceFilesHandlers) {
    on = handlers;
    const files = $(config.ids.files);
    const head = tag("div", "plugin-files-head");
    const reload = tag("button", "icon-btn");
    reload.id = config.ids.reload;
    reload.type = "button";
    reload.setAttribute("aria-label", "読み直す");
    reload.innerHTML = RELOAD_SVG;
    reload.onclick = () => rereadFiles(true);
    const path = tag("span", "plugin-files-path");
    path.id = config.ids.headPath;
    const tree = tag("div", "");
    tree.id = config.ids.tree;
    files.replaceChildren(head, tree);
    head.append(path, reload);
    // The place of the editors is under the terminal of the tabs, in the middle.
    const host = tag("div", "");
    host.id = config.ids.editors;
    host.hidden = true;
    $(config.ids.term).after(host);
    document.addEventListener("keydown", (e) => {
      if (shownEditor !== null && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save(shownEditor);
      }
    });
    window.addEventListener("focus", () => {
      if (timer !== null) rereadFiles();
    });
  }

  return { init, showTree, dropItem, hasEditor, isDirty, openEditor, showEditor, closeEditor, rereadFiles, watchFiles };
}

const pluginFiles = createWorkspaceFiles({
  source: "plugin-files",
  ids: {
    files: "plugin-files",
    headPath: "plugin-files-path",
    reload: "plugin-files-reload",
    tree: "plugin-tree",
    term: "plugin-term",
    editors: "plugin-editors",
  },
  listFiles: (folder, dir) => invoke("plugin_files", { folder, dir }),
  readFile: (folder, path, known) => (known === undefined ? invoke("plugin_file_read", { folder, path }) : invoke("plugin_file_read", { folder, path, known })),
  writeFile: (folder, path, content, crlf, signature) => invoke("plugin_file_write", { folder, path, content, crlf, signature }),
});

export const initPluginFiles = pluginFiles.init;
export const showTree = (plugin: Plugin | null) => pluginFiles.showTree(plugin);
export const dropPlugin = pluginFiles.dropItem;
export const hasEditor = pluginFiles.hasEditor;
export const isDirty = pluginFiles.isDirty;
export const openEditor = pluginFiles.openEditor;
export const showEditor = pluginFiles.showEditor;
export const closeEditor = pluginFiles.closeEditor;
export const rereadFiles = pluginFiles.rereadFiles;
export const watchFiles = pluginFiles.watchFiles;
