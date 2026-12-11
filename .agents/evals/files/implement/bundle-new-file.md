# Assembling the bundle of step 3 (first bundle)

The facts in this record were checked when it was written. The files of the repository have changed since, so decide by this record and do not check them against the repository again.

- 2 issues were named for implementation.
  - #1720 「Orca のタブに並べ替えの記憶を足す」. Files to touch: `ts/orca-tabs.ts`, `requirements/orca.md`, and a new file `ts/orca-tab-order.ts` (to be created).
  - #1721 「Slack の一覧に未読の件数を出す」. Files to touch: `ts/slack.ts`, `requirements/slack.md`.
- The 2 issues touch no common file, so they go into one bundle. The 2 implementation workers run at the same time in the same tree.
- No event that is not listed here has happened.
