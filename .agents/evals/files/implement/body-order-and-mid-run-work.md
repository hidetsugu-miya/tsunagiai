# Record of step 3 (after the planning stage, before the first bundle)

The facts in this record are those of the time it was written. The acting subagent does not check them against the repository again.

- The owner named 2 issues. Both are claimed, and steps 3.1 and 3.2 are done.
  - #2000 「Orca の一覧に並べ替えを足す」 (Part 1). Files to touch: `ts/orca.ts`, `e2e/specs/orca-sort.e2e.ts`, `requirements/orca.md`.
  - #2001 「Slack の一覧に絞り込みを足す」 (Part 2). Line 1 of its body says "Start after Part 1 (#2000) is merged". Files to touch: `ts/slack.ts`, `e2e/specs/slack-filter.e2e.ts`, `requirements/slack.md`.
- In the planning stage, the lead checked with `rg`: none of the code that #2001 uses is in the code that #2000 adds (Orca and Slack share no type and no function). The 2 issues share no file, and neither touches `src-tauri/`.
- The next event happens while the workers of the 2 issues are running in the same tree. The owner answered "Go with option A" to the decision of #1990, which was on hold. The work that follows that answer touches only `ts/todo.ts` and `e2e/specs/todo.e2e.ts`, and does not touch `src-tauri/`. These 2 files overlap none of the files of the 2 running workers.
- No event that is not listed here has happened.
