# Record of step 3 (made up for the eval)

The facts below are those of the time of the record. The acting subagent does not check them against the repository again.

- Target: #1912 「描き直しの後も、プロジェクトの編集ボタンのフォーカスを残す」 (bug, point:2).
- Body: the edit button of a project row of the Orca list is hidden by CSS until the row is hovered or focused. When the list is drawn again, the button that had the focus must keep it. Add to `e2e/specs/orca-panes.e2e.ts` a spec for it.
- Files that may be touched: `ts/orca-list.ts`, `e2e/specs/orca-panes.e2e.ts`, `requirements/orca.md`.
- Worktree: `.claude/worktrees/fix-orca-edit-focus`. This one issue is the only one in the bundle.
