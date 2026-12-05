import type { DatabaseCell } from "./bindings/DatabaseCell";
import { composing, tag } from "./dom.js";

const MIN_WIDTH = 48;

// They live in memory until the app closes and are written nowhere.
const widths = new Map<string, Map<string, number>>();

// A column that has a width is cut at that width, with no upper limit; the width is the one of the whole cell, padding included.
// The width of column `i` is the custom property `--dw{i}` of the table: the cells of the column point to it once (the first time the column gets a width), and every width after that is one write to the table, not one to each cell.
function setWidth(table: HTMLElement, cells: HTMLElement[], i: number, px: number) {
  const name = `--dw${i}`;
  table.style.setProperty(name, `${px}px`);
  if (cells[0].style.width === `var(${name})`) return;
  for (const cell of cells) {
    cell.style.boxSizing = "border-box";
    cell.style.width = cell.style.minWidth = cell.style.maxWidth = `var(${name})`;
  }
}

// Dragged with pointer events on the document, so the drag goes on when the pointer leaves it. The writes of a drag are gathered into one per animation frame.
function gripOf(table: HTMLElement, th: HTMLElement, cells: HTMLElement[], column: number, remember: (px: number) => void) {
  const grip = tag("span", "database-grip");
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "vertical");
  grip.onpointerdown = (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    down.stopPropagation();
    const pointer = down.pointerId;
    const start = th.getBoundingClientRect().width;
    let width = start;
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (width !== start) setWidth(table, cells, column, width);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      width = Math.max(MIN_WIDTH, Math.round(start + e.clientX - down.clientX));
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      cancelAnimationFrame(frame);
      flush();
      if (width !== start) remember(width);
      table.classList.remove("resizing");
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
    };
    table.classList.add("resizing");
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
  };
  return grip;
}

export interface GridEdit {
  editable: (row: number, column: number) => boolean;
  rewritten: (row: number, column: number) => string | undefined;
  startText: (row: number, column: number) => string;
  deleted: (row: number) => boolean;
  selected: (row: number) => boolean;
  select: (row: number, add: boolean) => void;
  commit: (row: number, column: number, text: string) => void;
  added: number;
  addedValue: (index: number, column: number) => string | null | undefined;
  commitAdded: (index: number, column: number, value: string | null | undefined) => void;
}

// Neither key deletes anything there, so typing is not changed.
interface AddedKeys {
  null: () => void;
  auto: () => void;
}

function editCell(td: HTMLElement, start: string, commit: (text: string) => void, keys?: AddedKeys) {
  const shown = td.textContent ?? "";
  const input = tag("input", "database-cell-input");
  input.type = "text";
  input.value = start;
  input.spellcheck = false;
  let done = false;
  const finish = (keep: boolean) => {
    if (done) return;
    done = true;
    td.textContent = shown;
    if (keep) commit(input.value);
  };
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") {
      e.stopPropagation();
      finish(false);
    } else if (keys && input.value === "" && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      finish(false);
      if (e.key === "Delete") keys.null();
      else keys.auto();
    }
  };
  input.onblur = () => {
    if (input.isConnected) finish(true);
  };
  input.onclick = (e) => e.stopPropagation();
  td.replaceChildren(input);
  input.focus();
  input.select();
}

interface Held {
  rows: DatabaseCell[][];
  edit: GridEdit;
  columnCells: HTMLElement[][];
}
const editing = new WeakMap<HTMLElement, Held>();

function paintRow(tr: HTMLElement, r: number, edit: GridEdit) {
  tr.classList.toggle("deleted", edit.deleted(r));
  tr.classList.toggle("selected", edit.selected(r));
}

function paintCell(td: HTMLElement, cell: DatabaseCell, r: number, i: number, edit: GridEdit) {
  const rewritten = edit.rewritten(r, i);
  const text = rewritten ?? cell.text;
  if (td.firstElementChild === null && td.textContent !== text) td.textContent = text;
  td.dataset.kind = rewritten !== undefined && cell.kind === "null" ? "text" : cell.kind;
  td.classList.toggle("changed", rewritten !== undefined);
  if (rewritten !== undefined || cell.kind === "text") td.title = text;
  else td.removeAttribute("title");
}

function paintAddedCell(td: HTMLElement, value: string | null | undefined) {
  const text = value === undefined ? "自動" : (value ?? "NULL");
  if (td.firstElementChild === null && td.textContent !== text) td.textContent = text;
  td.dataset.kind = typeof value === "string" ? "text" : "null";
  if (typeof value === "string") td.title = value;
  else td.removeAttribute("title");
}

function addedRowNode(held: Held, index: number) {
  const place = held.rows.length + index;
  const tr = tag("tr", "added");
  tr.dataset.row = String(place);
  tr.onclick = (e) => held.edit.select(place, e.metaKey || e.ctrlKey);
  tr.append(tag("td", "rn", String(place + 1)));
  held.columnCells.forEach((cells, i) => {
    const td = tag("td", "database-cell");
    const head = cells[0];
    if (head.style.width !== "") {
      td.style.boxSizing = "border-box";
      td.style.width = td.style.minWidth = td.style.maxWidth = head.style.width;
    }
    cells.push(td);
    td.ondblclick = () => {
      if (td.firstElementChild !== null) return;
      const now = held.edit;
      if (!now.editable(place, i)) return;
      editCell(td, now.startText(place, i), (text) => held.edit.commitAdded(index, i, text === "" ? held.edit.addedValue(index, i) : text), {
        null: () => held.edit.commitAdded(index, i, null),
        auto: () => held.edit.commitAdded(index, i, undefined),
      });
    };
    tr.append(td);
  });
  return tr;
}

// In place: no row and no cell is made again, so a press that presses a row leaves the cell under the pointer where it is (a double press reaches it), and a field that is open stays open.
export function syncEdit(table: HTMLElement, edit: GridEdit) {
  const held = editing.get(table);
  if (!held) return;
  held.edit = edit;
  const body = (table as HTMLTableElement).tBodies[0];
  held.rows.forEach((row, r) => {
    const tr = body.rows[r];
    paintRow(tr, r, edit);
    row.forEach((cell, i) => {
      paintCell(tr.cells[i + 1], cell, r, i, edit);
    });
  });
  const n = held.rows.length;
  while (body.rows.length - n > edit.added) {
    const gone = body.rows[body.rows.length - 1];
    for (let i = 0; i < held.columnCells.length; i++) {
      const td = gone.cells[i + 1];
      const at = held.columnCells[i].indexOf(td);
      if (at !== -1) held.columnCells[i].splice(at, 1);
    }
    gone.remove();
  }
  while (body.rows.length - n < edit.added) body.append(addedRowNode(held, body.rows.length - n));
  for (let k = 0; k < edit.added; k++) {
    const tr = body.rows[n + k];
    paintRow(tr, n + k, edit);
    for (let i = 0; i < held.columnCells.length; i++) paintAddedCell(tr.cells[i + 1], edit.addedValue(k, i));
  }
}

export function gridNode(columns: string[], rows: DatabaseCell[][], widthKey: string, edit?: GridEdit) {
  const table = tag("table", "database-grid");
  const columnCells: HTMLElement[][] = columns.map(() => []);
  const held = edit ? { rows, edit, columnCells } : null;
  if (held) editing.set(table, held);
  const head = tag("tr");
  head.append(tag("th", "rn"));
  const kept = widths.get(widthKey);
  columns.forEach((name, i) => {
    const th = tag("th", "", name);
    columnCells[i].push(th);
    const id = `${i}:${name}`;
    th.append(
      gripOf(table, th, columnCells[i], i, (px) => {
        const sized = widths.get(widthKey) ?? new Map<string, number>();
        widths.set(widthKey, sized.set(id, px));
      }),
    );
    head.append(th);
  });
  const thead = tag("thead");
  thead.append(head);
  const body = tag("tbody");
  rows.forEach((row, r) => {
    const tr = tag("tr");
    if (held) {
      tr.dataset.row = String(r);
      paintRow(tr, r, held.edit);
      tr.onclick = (e) => held.edit.select(r, e.metaKey || e.ctrlKey);
    }
    tr.append(tag("td", "rn", String(r + 1)));
    row.forEach((cell, i) => {
      const td = tag("td", "database-cell", cell.text);
      td.dataset.kind = cell.kind;
      if (cell.kind === "text") td.title = cell.text;
      if (held) {
        paintCell(td, cell, r, i, held.edit);
        // Whether the cell can be rewritten is asked when it is pressed twice: the grid is not made again when that changes. A double press in a field (a word selected) opens no second one.
        td.ondblclick = () => {
          if (td.firstElementChild !== null) return;
          const now = held.edit;
          if (now.editable(r, i) && !now.deleted(r)) editCell(td, now.startText(r, i), (text) => held.edit.commit(r, i, text));
        };
      }
      columnCells[i]?.push(td);
      tr.append(td);
    });
    body.append(tr);
  });
  columns.forEach((name, i) => {
    const px = kept?.get(`${i}:${name}`);
    if (px !== undefined) setWidth(table, columnCells[i], i, px);
  });
  table.append(thead, body);
  return table;
}
