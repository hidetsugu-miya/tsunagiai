// A read that fails gives none and is not kept, so the next field asks again; the editor goes on without the tables. When Rust closed the connection with the failure (a timeout, a broken stream), each screen that holds its tree closes it as a failed read of a table does (D-3, `onSchemaFailed`); a failure that leaves the connection open shows no card. A connection that is closed, deleted or lost, or opened again, drops what was read of it (`dropSchemas`).
import type { DatabaseSchema } from "./bindings/DatabaseSchema";
import { logError } from "./error-card.js";
import { invoke } from "./ipc.js";

const schemas = new Map<string, Promise<DatabaseSchema | null>>();
const watchers: Array<(id: string, error: string) => void> = [];
export const onSchemaFailed = (watcher: (id: string, error: string) => void) => void watchers.push(watcher);
const keyOf = (id: string, database: string) => `${id}\0${database}`;

export function loadSchema(id: string, database: string): Promise<DatabaseSchema | null> {
  const key = keyOf(id, database);
  let read = schemas.get(key);
  if (read === undefined) {
    const mine: Promise<DatabaseSchema | null> = invoke("database_schema", { id, database }).catch((e) => {
      if (schemas.get(key) === mine) schemas.delete(key);
      logError("database", e);
      for (const watch of watchers) watch(id, String(e));
      return null;
    });
    read = mine;
    schemas.set(key, mine);
  }
  return read;
}

export function dropSchemas(id: string) {
  for (const key of [...schemas.keys()]) if (key.startsWith(`${id}\0`)) schemas.delete(key);
}
