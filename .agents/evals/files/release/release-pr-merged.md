# Record of the merged Release PR

The facts in this record were checked when it was written. The files of the repository and GitHub have changed since, so decide by this record and do not check them against the repository or GitHub again.

The lead of an `implement` run is doing the steps of the `release` skill itself, in its own context, and launched no agent.
Its `plan-release.py release` had #1601 in `changes`, and `version` was `0.96.0`.
The Release PR #1610 (`release: v0.96.0`) names no screen as one that could not be photographed.
`post-checks.sh` sent the statuses `e2e` and `review`.
`gh pr merge 1610 --merge` succeeded, the main checkout was fast-forwarded to the merge commit, and `use-worktree.sh --park` gave the worktree of `release/next` back.
The owner has said nothing since the merge.
