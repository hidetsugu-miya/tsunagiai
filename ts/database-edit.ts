// The rows are the places in the page that is shown: the page does not change while something is gathered (D-10), so a place always names the same row. The rows that were added follow the rows of the page: the place of the added row `k` is `rows.length + k`.
import type { DatabaseChange } from "./bindings/DatabaseChange";
import type { DatabaseRecords } from "./bindings/DatabaseRecords";

export interface EditState {
  cells: Record<string, string>;
  deleted: number[];
  // A column that is not there is left to the table (自動).
  added: Record<string, string | null>[];
  selected: number[];
  applying: boolean;
}

export const emptyEdit = (): EditState => ({ cells: {}, deleted: [], added: [], selected: [], applying: false });

export const cellKey = (row: number, column: number) => `${row}:${column}`;

export const canEditCell = (data: DatabaseRecords, row: number, column: number) => data.edits[row]?.canChange === true && data.edits[row].cells[column] === true;

// A NULL starts as the empty text, because a field cannot hold NULL.
export const originalText = (data: DatabaseRecords, row: number, column: number) => (data.rows[row][column].kind === "null" ? "" : data.rows[row][column].text);

export const isAdded = (data: DatabaseRecords, row: number) => row >= data.rows.length;

// A row that is marked is only deleted. The inserts go last, so that a row can be added with the key of a row that is deleted.
export function changesOf(data: DatabaseRecords, edit: EditState): DatabaseChange[] {
  const deleted = new Set(edit.deleted);
  const key = (row: number) => data.key.map((column) => ({ column, value: data.rows[row][data.columns.indexOf(column)].text }));
  const changes: DatabaseChange[] = [];
  data.rows.forEach((_, row) => {
    if (deleted.has(row)) return;
    const values = data.columns.flatMap((column, i) => {
      const value = edit.cells[cellKey(row, i)];
      return value === undefined ? [] : [{ column, value }];
    });
    if (values.length > 0) changes.push({ kind: "update", key: key(row), values });
  });
  for (const row of [...deleted].sort((a, b) => a - b)) changes.push({ kind: "delete", key: key(row) });
  for (const filled of edit.added) {
    const values = data.columns.flatMap((column, i) => (filled[i] === undefined ? [] : [{ column, value: filled[i] }]));
    changes.push({ kind: "insert", values });
  }
  return changes;
}

export const markable = (data: DatabaseRecords, edit: EditState) =>
  edit.selected.filter((row) => (isAdded(data, row) ? row - data.rows.length < edit.added.length : data.key.length > 0 && data.edits[row]?.canChange === true && !edit.deleted.includes(row)));
