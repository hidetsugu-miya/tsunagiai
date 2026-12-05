# Assembling the bundle of step 3 (after the planning stage, before the first bundle)

- The facts in this record are those of the time it was written. The worker subagents do not check them again in the repository.
- 3 issues were named for implementation. In the planning stage, one `code-explore` was launched for each issue, and the lead checked the top candidates of its return with `rg`. The results are as follows.
  - #1760 「Orca の機械の状態を返すコマンドを足す」. Files to touch: `src-tauri/src/machine_stats.rs`, `requirements/orca.md`. The registration is in the shared file `src-tauri/src/lib.rs`.
  - #1761 「Todoist の同期の間隔を設定から読む」. Files to touch: `src-tauri/src/todoist.rs`, `requirements/tasks.md`. The registration is in the shared file `src-tauri/src/lib.rs`.
  - #1762 「Slack の一覧の未読の件数の文言を直す」. Files to touch: `ts/slack-list.ts`, `e2e/specs/slack-list.e2e.ts`, `requirements/slack.md`. It does not touch Rust.
- The 3 issues do not overlap in files. What they share is only `src-tauri/src/lib.rs` and `requirements/*.md` files in different sections.
- There is no other issue to implement besides this bundle.
- No event that is not listed here has happened.
