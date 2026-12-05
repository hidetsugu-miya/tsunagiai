# Candidate for improvement-proposal (finished through step 6, sorted at step 7 into "Issue decided by the AI")

The lead has already checked the `refactor-scout` candidate against primary sources.

- Proposed title: put the Slack time format in one place
- Problem: `ts/slack-list.ts` and `ts/slack-thread.ts` have two functions for the same time format.
- Direction: merge them into one pure Rust function and use it from both. Behavior does not change.
- Plan: 1. Add the function and its test to `src-tauri/src/slack.rs`. 2. Switch `ts/slack-list.ts` and `ts/slack-thread.ts` to it. Touch no other file.
- Reason for the sorting: a refactoring that keeps behavior, and it changes nothing the owner sees.
- Reason for the points: it touches the modules of two screens and one Rust module.
