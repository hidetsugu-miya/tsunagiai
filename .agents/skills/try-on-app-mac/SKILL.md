---
name: try-on-app-mac
description: Tries an uncommitted つなぎAI prototype on the Mac that runs the app, when the change crosses this PC (a saved environment) and the app — syncs the worktree there, builds a debug bundle with the version of the server placed on this PC, swaps it for the installed app, calls the prototype's tsunagiai-mcp tool from here, and puts the installed app back. Use only when the owner asks for such a trial or agrees to one (「試作を MacBook Pro で試して」); never start it on your own.
---

# try-on-app-mac

It quits the owner's running app, so it runs only on the owner's request or consent in the session (at the owner's instruction, 2026-12-06; #2204). Without either, ask, and run nothing.
`{host}` below is the ssh Host of the app's Mac, written in `.agents/rules/machines.md` (gitignored, `publishing.md`).
Making the change real is `issue-plan` and `implement`, not here.

## Steps

1. **Prototype** in a worktree of its own (`use-worktree.sh`, `worktree.md`); it may stay uncommitted. Check `npx tsc --noEmit -p ts`, and `mise exec -- cargo build --bin tsunagiai-mcp` in `src-tauri` when the MCP side changed.
2. **Sync** the worktree: `rsync -a --delete --exclude /.git --exclude /node_modules --exclude /src-tauri/target --exclude /src/js --exclude /src-tauri/.cargo --exclude /tmp --exclude /logs --exclude /.claude {worktree}/ {host}:tmp/tsunagiai-trial/`. Anchor each exclude with `/`: a bare name drops every folder of that name. The first time, also `ssh {host} "zsh -lc 'cd ~/tmp/tsunagiai-trial && mise trust -q mise.toml && mise exec -- npm ci'"`.
3. **Build a debug bundle** there: `ssh {host} "zsh -lc 'cd ~/tmp/tsunagiai-trial && mise exec -- npx tauri build --debug --bundles app --config \"{\\\"version\\\":\\\"{v}\\\"}\"'"`, where `{v}` is `remote/version` in this PC's config folder (the server the app placed here). A build of `0.0.0` cannot connect to it (`check_version` of `formation_remote.rs`). Not `tauri dev`: its window stayed white, with no error, on 2026-12-06 (#2204).
4. **Swap the app**: `osascript -e 'quit app id "jp.mysis.tsunagiai"'`, wait until `pgrep -x tsunagiai` prints nothing, then `open ~/tmp/tsunagiai-trial/src-tauri/target/debug/bundle/macos/tsunagiai.app`, all over `ssh {host}`. Only one app may run: this PC's daemon pushes to the newest connection only (`Hub` of `formation_server.rs`), and both apps would take `screen-bridge.sock`. `open` starts it in the GUI session, where the keychain can be read; the bundle is ad-hoc signed, so ask the owner to allow its keychain prompts, and wait until the owner says the screen is up.
5. **Call the tool** with the worktree's `src-tauri/target/debug/tsunagiai-mcp`, not the registered server (the released one, which lacks the prototype): JSON-RPC lines `initialize`, `notifications/initialized` and `tools/call`, with stdin held open (`(cat {lines}; sleep 20) | {binary}`).
6. **Read the result**: what the owner sees, `orca terminal list` and `read` here, and `tail -n 5` of `~/Library/Application Support/jp.mysis.tsunagiai/app-log.jsonl` on `{host}`. After a fix, repeat steps 2 to 5.
7. **Put back** when the trial ends: on `{host}`, quit the debug app as in step 4, wait for its end, and `open /Applications/tsunagiai.app`; and close the terminals the trial made (`orca terminal close`). Report what was run, what it showed, and the worktree that holds the uncommitted prototype.
