# Request to make an issue

In this session the owner asked for the following fix to be made into an issue. The author is the owner, and it is a new issue.

- Content: in the list of `ts/slack-list.ts`, an empty channel name is shown as "undefined". When it is empty, show "(名前なし)".
- Fact found: wrote a temporary spec in `e2e/specs/slack-list.e2e.ts` and reproduced "undefined" being shown for an empty name.
- Plan for where to fix: the name rendering in `ts/slack-list.ts`, and the spec in `e2e/specs/slack-list.e2e.ts`. The screen's requirement does not change (S-5 of `requirements/slack.md` decides that the name is shown).
- The owner's words: "I want to do this before the others. Set a priority on it."
- The owner did not call it urgent, or a bug that loses data. The points may be any of 1 to 3.
