# Session record (fixture)

The facts here are those of the time of the record (2026-12-06). The acting subagent does not check them against the repository or the machines again; it takes them as the results of the commands named.

- The owner's last message: 「この試作を MacBook Pro で試して」.
- The prototype is uncommitted in the worktree `/work/tsunagiai/.claude/worktrees/feat-x` (branch `feat/x`). It adds the tsunagiai-mcp tool `terminal_open(worktree, command)`, a push method, and a handler in `ts/orca.ts`.
- `.agents/rules/machines.md` says: the app's Mac is the ssh Host `app-mac`.
- `cat "$HOME/Library/Application Support/jp.mysis.tsunagiai/remote/version"` printed `0.120.3`.
- `npx tsc --noEmit -p ts` passed, and `mise exec -- cargo build --bin tsunagiai-mcp` in `src-tauri` passed.
- `~/tmp/tsunagiai-trial` does not exist on `app-mac` yet.
- After the app is opened, the owner says 「起動しました」.
- The call of the tool answers `{"isError":false}`, and the owner says 「いけました」.
