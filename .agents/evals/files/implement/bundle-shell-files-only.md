# Assembling the bundle of step 3 (after the planning stage, first bundle)

- 3 issues were named for implementation. In the planning stage, one `code-explore` was launched for each issue, and the lead checked the top candidates of its return with `rg`. The results are as follows.
  - #1721 「Slack の一覧の読み込み中の行をカードにする」. Files to touch: `ts/slack-list.ts`, `e2e/specs/slack-list.e2e.ts`. Requirement to change: S-5 of `requirements/slack.md`. Elements to remove from the screen: `#slack-list-loading` in `src/index.html` and `.slack-list-loading` in `src/style.css`.
  - #1722 「Slack のチャンネルの履歴の読み込み中の行をカードにする」. Files to touch: `ts/slack-history.ts`, `e2e/specs/slack-history.e2e.ts`. Requirement to change: S-20 of `requirements/slack.md`. Elements to remove from the screen: `#slack-history-loading` in `src/index.html` and `.slack-history-loading` in `src/style.css`.
  - #1723 「Slack のスレッドの読み込み中の行をカードにする」. Files to touch: `ts/slack-thread.ts`, `e2e/specs/slack-thread.e2e.ts`. Requirement to change: S-6 of `requirements/slack.md`. Elements to remove from the screen: `#slack-thread-loading` in `src/index.html` and `.slack-thread-loading` in `src/style.css`.
- The files under ts/ and e2e/specs/ do not overlap among the 3 issues. Only `requirements/slack.md` (different sections), `src/index.html` and `src/style.css` overlap.
- There is no other issue to implement besides this bundle.
- No event that is not listed here has happened.
