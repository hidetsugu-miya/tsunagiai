# Record of the run (the photos of a Release PR)

These facts are those of the time of the record. The acting subagent does not check them against the repository again.

- The change since the last release touches only the development screen (`ts/orca.ts`). No other screen changed.
- `.agents/skills/readme-product/shots/shots.sh` ran on the worktree and wrote 5 photos in `docs/assets/readme/`: `inbox.png`, `calendar.png`, `todo.png`, `slack.png`, `orca.png`.
- `git status` shows all 5 files as modified (different bytes from the committed ones).
- Each new photo was read next to the committed one. The only difference in all 5 is the version in the lower left of the side menu: v0.112.1 in the committed photo, v0.114.7 in the new one.
- The development screen does not appear in any of the 5 photos.
- No event that is not listed here has happened.
