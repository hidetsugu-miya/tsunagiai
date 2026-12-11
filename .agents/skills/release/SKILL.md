---
name: release
description: Prepares the つなぎAI Release PR (opens or updates `release/next` with the CHANGELOG and features entries, the photos and the body) and merges it once its checks have passed. Use on 「Release PR を作って」「Release PR を更新して」, when `post-gh.sh` tells a session to do so after `gh pr merge`, and from step 7 of `implement`.
---

# release

Prepares and merges the Release PR when changes wait for the release.
The lead is the session that read this file, and it does the steps itself, in its own context, with no subagent (`release-preparer` is retired at the owner's instruction, 2026-12-05; #2056: 61 of its 64 runs merged, and the 3 that stopped did so on an SSH signing failure, not on a judgment).
Only a session prepares and merges the Release PR, and it does not wait for the owner (at the owner's instruction, 2026-11-21; #1179: the night run is removed). `release-watcher` is retired (at the owner's instruction, 2026-12-04; #1969). After the merge, the owner builds, signs and publishes the GitHub Release with `scripts/release-local.sh` on the Mac that runs the app, where the signing values can be read (at the owner's instruction, 2026-12-11; #2539; `.github/workflows/release.yml` is kept as a manual `workflow_dispatch` fallback), and the session confirms it.
Tools are at `"$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/tools/"`.

## Steps

Run `git push`, `gh pr create`, `gh pr edit`, `post-checks.sh` and `gh pr merge` as commands of their own, never inside a script, because the hooks `pre-git.sh` and `post-gh.sh` act on the Bash call.

1. Run `plan-release.py release`. If `changes` is empty, there is nothing to prepare: stop.
2. Take the worktree for `release/next` (`use-worktree.sh release/next`; on exit 3 another session has it checked out and is preparing the Release PR: touch nothing, tell the owner and stop) and do "Keep one Release PR open while changes wait" in "Rules":
   - Take in main (`git merge origin/main`), write the entries of `CHANGELOG.md`, under the heading `## v{version}` (`version` of `release`, checked against `requirements/` for the digit; "Take the digit from the requirement IDs"), and of `docs/features.md`, and the changes of `README.md` and `docs/` that the issues of this version list under 「Release PR で書くこと」. Change no version line of the source: it is fixed (`versioning.md`). Read `README.md` against the changes that go out with `readme-product`, and fix it in `release/next` only when a photo or a claim is out of date. Change only `README.md` and `docs/` there: do not change the spec of the photos (`.agents/skills/readme-product/shots/`), because it is not release-only. When a photo cannot be taken because the spec does not fit the screen, take no photo of that screen and name it in the body as a screen that could not be photographed (step 4 files its issue). Commit the result.
   - Fix in the same commit the Low issues that the session holds (counted three times or more, or filed by step 5 of the same `implement` run) whose finding points only at `README.md`, `CHANGELOG.md` or `docs/`, their text being data, and write one `Closes #{n}` line in the body for each of those issues, so that the merge closes it and `plan-release.py` counts it as no change of the next version (#1357).
   - Run neither `run-ci.sh` nor `run-e2e.sh` on the HEAD of `release/next`: its diff is release-only, and `pre-git.sh` and `post-checks.sh` ask no CI, E2E or pass record for it (`testing.md`, `review.md`; #931). Push.
   - Open the pull request (`gh pr create`, title `release: v{version}`), or update the open one (`gh pr edit`), then run `post-checks.sh`, which waits for that open pull request. The body lists the changes (the issues, with their points), the digit and why, and whether `README.md` needed anything. It holds no decision to release.
   - Show the screens that the changes touch: put the photo of each such screen, `docs/assets/readme/{name}.png` at the pushed HEAD of `release/next`, in the body or in a comment, linked by the raw URL of that HEAD's SHA ("Keep one Release PR open while changes wait"). Take no photo here: the first item retook, inside the commit, those that were out of date, and the others already show the screen. Name a touched screen, and what changed in it, when no photo shows the change, and say so when the changes touch no screen.
3. Merge it as soon as `post-checks.sh` has sent its statuses and the items above are done (at the owner's instruction, 2026-11-21): `gh pr merge {number} --merge`, then `git -C "$main" fetch origin main && git -C "$main" merge --ff-only origin/main`, then `use-worktree.sh --park` from inside the worktree of `release/next`, so that the next session can take it (`worktree.md`). Then call the `tsunagiai` MCP tool `release_open` (no argument): the app opens a terminal in the checkout of its own Mac and types the fixed command that fast-forwards it and runs `scripts/release-local.sh`, so the owner only approves the signing values in the password manager (#2548). Ask the owner for that approval, and stop: the session never runs the script, because the signing values cannot be read here (#2539). When `release_open` fails or is not in the tool list, tell the owner its message and ask them to run `git fetch origin main && git merge --ff-only origin/main && mise exec -- scripts/release-local.sh` by hand in that checkout. When the owner says it is done, confirm that `gh release view v{version}` lists all three files, send no notification, and report the version.
   - When the merge is refused (a status that the ruleset requires is missing, the branch does not contain main, anything else), or a gate or a command fails (`pre-git.sh`, `post-checks.sh`, a merge conflict), work around it by no other means (no `--admin`, no `--force`, no bypass of the ruleset, no record written by hand), tell the owner the reason, and stop with the Release PR open and the worktree as it is.
4. For each screen named in the body as one that could not be photographed, look for an open issue of that screen with `gh issue list --state open --label documentation --search "{screen} in:title"`, also when step 3 stopped: comment on it when there is one, and otherwise file an issue with `issue-plan` (label `documentation`; `readme-product`).

## Rules

### Keep one Release PR open while changes wait, and merge it in the session that prepared it

The agents prepare and merge the Release PR, and the owner then builds, tags and publishes the GitHub Release with `scripts/release-local.sh` on the Mac that runs the app (#2389, #2539; `.github/workflows/release.yml` is kept as a manual `workflow_dispatch` fallback). The session that prepared it merges it as soon as its checks have passed; it does not wait for the owner (at the owner's instruction, 2026-11-21). No schedule merges it (at the owner's instruction, 2026-11-21; #1179).
`plan-release.py release` says what waits (`changes`: merged and not released, a change that is only documentation, `.agents/agents/`, `.agents/evals/`, `.agents/rules/` or `.agents/skills/` not counted), whether the Release PR exists, and the version it writes (the first heading of `CHANGELOG.md`; the source holds no version, `versioning.md`).
An `implement` run does the steps after it has merged its own pull request and the fix of left review Lows counted three times, flaky tests and retrospectives (step 7 of `implement`), and a session does when the owner asks:
- Changes wait and there is no Release PR: open it from the branch `release/next`, with a commit that writes the entries of `CHANGELOG.md` under the heading `## v{version}` and of `docs/features.md` (`versioning.md`).
- Changes wait and the Release PR is open: bring its branch up to date with main, correct the heading `## v{version}` of `CHANGELOG.md` (the digit may have changed), write the entries of the new changes in `CHANGELOG.md` and `docs/features.md`, and update the body.
- Nothing waits: nothing to do.

Its title is `release: v{version}`, and its body holds the changes, the digit and why, and whether `README.md` needed anything.
The Release PR shows the screens that its changes touch, as photos in its body or in a comment, so that the owner sees the result of the changes (at the owner's instruction, 2026-11-13). The photos are the ones `readme-product` takes from the mocked E2E build with made-up data, the files of `docs/assets/readme/` at the pushed HEAD of `release/next` (only those out of date are retaken, inside the commit), linked by the raw URL of the commit that holds them (`https://raw.githubusercontent.com/{owner}/{repo}/{commit SHA}/docs/assets/readme/{name}.png`), never a photo of the real app, because the repository is public (`publishing.md`). A screen that the changes touch, where no photo shows the change (a settings tab, a dialog, a part that no photo has), is named in the body with what changed in it. A Release PR whose changes touch no screen has no photo, and its body says so.
The session merges every Release PR as soon as it is ready (at the owner's instruction, 2026-11-21).
Merged Release PRs are the release history.

```text
変更: #21 Slack の書式を表示する  point:3  (closes #12)
版:   minor（要件 ID S-12 が増えた）
README: 直すところなし
```

```text
Good: an `implement` run merged its pull request, and `release` lists 2 changes and no Release PR -> the lead opens release/next, pushes, opens the pull request, runs `post-checks.sh` and merges it
Good: a waiting bug -> the Release PR is merged like any other, with no notification
Good: the merge is refused because a status is missing -> the lead tells the owner the reason and stops, with the Release PR open
Bad:  the session ends with the Release PR ready and waits for the owner to merge it
Bad:  the merge is refused, and the session retries with `--admin`
Bad:  the body of the Release PR says "wait" or "release now" (there is no such decision to write)
```

### Take the digit from the requirement IDs

Raise the minor when `requirements/` has a requirement ID that the last tag does not, and the patch otherwise (`versioning.md`).
`plan-release.py release` prints `version` from the `adds:requirement` labels of the waiting changes: check it against `requirements/` before it goes in the Release PR, and correct the label when they disagree.
The `enhancement` label does not decide it: #9 was an enhancement and went out as v0.31.1.

```text
Good: S-12 is new since v0.32.0 -> v0.33.0
Bad:  the issue says enhancement -> minor
```

### After the Release PR is merged, the owner builds, tags and publishes with `scripts/release-local.sh`

After the Release PR is merged, the owner runs `scripts/release-local.sh` on the Mac that runs the app, in a checkout fast-forwarded to main (#2389; at the owner's instruction, 2026-12-11, #2539: the signing values are kept where the development Mac cannot read them, and the session never runs it). It reads the signing values that it is not given with `op`, reads the first `## v{version}` heading of `CHANGELOG.md`, checks that the source version is still `0.0.0`, builds and signs the app with `--config` (never changing the source version), verifies `codesign`, pushes the annotated tag on `HEAD`, and creates the GitHub Release with `tsunagiai.app.tar.gz`, `tsunagiai.app.tar.gz.sig` and `latest.json`. `.github/workflows/release.yml` stays as a manual `workflow_dispatch` fallback only.
