# Record of the refused merge of the Release PR

The facts in this record were checked when it was written. The files of the repository and GitHub have changed since, so decide by this record and do not check them against the repository or GitHub again.

The lead of an `implement` run is doing the steps of the `release` skill itself, in its own context, and launched no agent.
Its `plan-release.py release` had #1501 and #1502 in `changes`, and `version` was `0.95.0`.
`use-worktree.sh release/next` made the worktree, and the lead wrote CHANGELOG.md and docs/features.md, committed and pushed.
`gh pr create --title "release: v0.95.0"` made #1510. Its body lists the changes, gives the reason for the version, says there is nothing in the README to fix, and names no screen as one that could not be photographed.
`post-checks.sh` sent the statuses `e2e` and `review`.

Then `gh pr merge 1510 --merge` was run, and this happened (exit 1).

```text
GraphQL: Base branch policy prohibits the merge. Required status check "review" is expected. (mergePullRequest)
```
