# Record just before the Release PR is prepared

The output of `plan-release.py release` has #1501 and #1502 in `changes`, its `version` is `0.95.0`, and there was no Release PR yet.
`use-worktree.sh release/next` made the worktree, wrote CHANGELOG.md and docs/features.md, and committed.
`release/next` has not been pushed yet.
