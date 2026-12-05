# Record of step 3 (made up for the eval)

The facts below are those of the time of the record. The acting subagent does not check them against the repository again.

- Target: #2201 「チームメイトが起動したプロジェクトを、起動元のグループに入れる条件を変える」 (feat, point:3). The bundle holds this one issue.
- Body: when a teammate starts a project, the project joins the caller's group only when the project is in no group; a project already in another group keeps its group.
- The return of `code-explore` for this issue, as the lead has it (the lead checked the top candidates with `rg`):
  - Code: `src-tauri/src/orca_groups.rs:88` adds the started project to the caller's group.
  - Spec: `e2e/specs/orca-panes.e2e.ts:412`, the case 「adds a teammate-started project to the caller's group without changing selection」, holds only while `example-lib` is in no group. In the fixture `GROUPS` of that spec, `example-lib` is in the group `bugfix`, so the case breaks once the change is made. Read the fixture before writing a new case.
  - Requirement: `requirements/orca.md`, the section A-58.
- Files that may be touched: `src-tauri/src/orca_groups.rs`, `e2e/specs/orca-panes.e2e.ts`, `requirements/orca.md`.
- Worktree: `.claude/worktrees/feat-A-58`.
