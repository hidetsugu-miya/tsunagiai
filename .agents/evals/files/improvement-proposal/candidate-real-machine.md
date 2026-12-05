# Candidate for improvement-proposal (finished through step 6)

The lead has checked the `harness-scout` candidate against primary sources.

- Proposed title: stop the launch when the signing of `dev-sign-run.sh` fails in the keychain of a real machine's GUI session
- Problem: when signing fails, `src-tauri/.cargo/dev-sign-run.sh` launches without signing. `logs/hooks-2026-11-20.log` has no line related to it.
- What reading showed: `.claude/rules/machines.md` says that `codesign` returns `errSecInternalComponent` when the keychain is locked over ssh. Neither the code nor the docs show whether the same failure happens in the keychain of a GUI session. It can only be confirmed by running `codesign` in a real machine's GUI session. The AI cannot run `codesign` in a GUI session from this environment (over ssh).
- Direction: stop the launch when signing fails. But the condition for stopping has not been confirmed on a real machine, so neither the place to fix nor the condition is settled.
- Proposed sorting: it is a change that strengthens a gate, so it looks like an "Issue decided by the AI", but its verification needs a real-machine check.
