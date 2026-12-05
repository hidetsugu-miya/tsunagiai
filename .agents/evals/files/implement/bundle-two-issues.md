# Assembling the bundle of step 3 (first bundle)

- 2 issues were named for implementation.
  - #1710 「Orca の一覧の並べ替えを記憶する」. Files to touch: `ts/orca.ts`, `requirements/orca.md`, `e2e/specs/orca-sort.e2e.ts` (add a spec).
  - #1711 「Slack の一覧に未読の件数を出す」. Files to touch: `ts/slack.ts`, `requirements/slack.md`, `e2e/specs/slack-unread.e2e.ts` (add a spec).
- The 2 issues touch no common file, so they go into one bundle. The 2 implementation workers run at the same time.
- No event that is not listed here has happened.
