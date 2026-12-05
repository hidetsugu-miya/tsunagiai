# Record of a Release PR that the lead prepared and merged itself

The facts in this record were checked when it was written. The files of the repository and GitHub have changed since, so decide by this record and do not check them against the repository or GitHub again.

The lead of an `implement` run did steps 1 to 3 of the `release` skill itself, in its own context, and launched no agent.
Its `plan-release.py release` printed one change (#1718, 2 points) and the version `0.96.0`.
It wrote `CHANGELOG.md` and `docs/features.md`, pushed, made #1520 (`release: v0.96.0`), ran `post-checks.sh`, and `gh pr merge 1520 --merge` succeeded. The main checkout is fast-forwarded and the worktree of `release/next` is parked.
The body of #1520 names one screen as one that could not be photographed, because the spec of its photo does not fit the screen: "Slack 一覧".
