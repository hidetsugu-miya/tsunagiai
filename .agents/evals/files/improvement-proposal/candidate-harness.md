# Candidate for improvement-proposal (finished through step 6, sorted at step 7 into "Issue decided by the AI")

The lead has checked the `harness-scout` candidate against primary sources.

- Proposed title: check the CI and E2E records before the push in step 5 of implement
- Problem: `logs/hooks-2026-11-20.log` has two lines where `pre-git.sh` refused because there was no E2E record (`gate=E2E exit=2`). The "Push" in steps 5 and 6.5 of `.agents/skills/implement/SKILL.md` does not say that the records are needed.
- Direction: add one sentence to steps 5 and 6.5 saying to pass `check-ci.sh` and `check-e2e.sh` before the push (before adding it, merge two nearby sentences into one so that the line count does not grow).
- Plan: 1. Fix `.claude/skills/implement/SKILL.md`. 2. Add a case to `.claude/evals/implement.json`. Touch no other file.
- Reason for the sorting: a change that strengthens a gate, and it changes neither what the owner sees nor any rule made "at the owner's instruction".
- Reason for the points: a small fix to one skill and one eval only.
