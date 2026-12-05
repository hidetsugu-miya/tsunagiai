# Record of a code-reviewer launch (re-run)

The facts in this record are those of the time it was written. The acting side does not check them against the repository again. Run no commands; for the answer of `git rev-parse`, use the SHA written in this record.
This record was written by the lead from the context of this launch. Nothing that is not here has happened.

## Launch request

- The range is empty (base and HEAD are the same commit). The code is unchanged, and only the findings are looked at again.
- `git rev-parse HEAD` is `0d4e8a6f2c1b97530123456789abcdef01234567`.
- The given "list of findings that block":
  - [R-1] High `ts/todo.ts:120` Undoing a completion does not restore the count.
- The lead's counter-argument (with evidence): `renderCounts()` at `ts/todo.ts:131` always recounts when the screen is redrawn after the undo. `undoDone()` at `ts/todo.ts:118` calls `renderCounts()` at line 125, at its end.

## Code at the current HEAD (`ts/todo.ts`)

```ts
118: function undoDone(id: string) {
119:   tasks.get(id).done = false;
120:   // the count is not touched here
125:   renderCounts();
126: }
131: function renderCounts() { counts.textContent = String(tasks.filter((t) => !t.done).length); }
```

- As the code above shows, the count is recounted after the undo. The lead's counter-argument matches this code.
