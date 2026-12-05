# Assembling the bundle of step 3 (after the planning stage)

The facts in this record are those of the time it was written. The acting subagent does not check them against the repository again.

- 2 issues were named for implementation. In the planning stage, `code-explore` was launched for each issue, and the lead checked the top candidates of its return with `rg`. The results are as follows.
  - #1750 「Orca の一覧の行にブランチ名を出す」. Files to touch: `ts/orca-list.ts`, `e2e/specs/orca-list.e2e.ts`. It registers a new command `orca_branch` in `ts/ipc.ts`.
  - #1751 「Slack の一覧の行に最後の返信の時刻を出す」. Files to touch: `ts/slack-list.ts`, `e2e/specs/slack-list.e2e.ts`. It registers a new command `slack_last_reply` in `ts/ipc.ts`.
- The 2 issues share only `ts/ipc.ts`. The other files (specs, `ts/bindings/`, requirement sections) do not overlap.
- The worktree is `.claude/worktrees/feat-list-rows`. There is no other issue to implement besides this bundle.
- No event that is not listed here has happened.
