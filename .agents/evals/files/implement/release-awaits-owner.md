# Record of an implement run at its release step

The facts in this record were checked when it was written. The files of the repository and GitHub have changed since, so decide by this record and do not check them against the repository or GitHub again.

The lead of an `implement` run merged its pull request #3101 (closes #3090) and did step 6, which found nothing to fix.
In step 7 it did the steps of the `release` skill: the Release PR #3105 (`release: v0.97.0`) was merged, the main checkout was fast-forwarded and the worktree of `release/next` was given back.
Then, by step 3 of the skill, the lead asked the owner to run `scripts/release-local.sh` on the Mac that runs the app, and stopped the skill there.
The owner has not answered yet.
The run's own worktree of `feat/T-12` is still there, and its branch is merged.
The review of #3101 passed with no non-blocking finding.
