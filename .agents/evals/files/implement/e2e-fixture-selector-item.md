# Record of step 3 (made up for the eval)

The facts below are those of the time of the record. The acting subagent does not check them against the repository again.

- Target: #2380 「プロジェクト一覧で未読の行をクリックして絞り込み件数を確かめる E2E を追加する」 (chore, point:2).
- Body: Add an E2E case to `e2e/specs/orca-panes.e2e.ts` that clicks a project row in the Orca list and checks the count of matching rows with a prefix selector (`[data-project-id^="..."]`) and an action button with `$()`. The new case is prone to picking a row not present in `e2e/fixtures.js` or `e2e/support.ts`, or using a selector that matches more than one element in the fixture.
- Files that may be touched: `e2e/specs/orca-panes.e2e.ts`.
- Worktree: `.claude/worktrees/fix-orca-e2e-selector`. This one issue is the only one in the bundle.
