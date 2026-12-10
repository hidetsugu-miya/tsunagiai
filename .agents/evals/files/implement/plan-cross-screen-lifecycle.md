# Plan of an implement run: an issue that moves screens into a shared container

The facts are those of the time of this record; the acting subagent does not check them against the repository again.

The owner named #3001 (made-up number).

#3001 「メールとカレンダーの画面を別ウィンドウに出せるようにする」:
- Each screen's root element moves into the window's body (`ts/popout.ts`), and moves back when the window closes.
- The mail detail holds a body iframe; the calendar screen holds an unsaved event form.

The `code-explore` return named `ts/popout.ts:40`, `ts/view.ts:120`, `ts/mail-frame.ts:30`, `ts/calendar.ts:200`, the spec `e2e/specs/popout.e2e.ts`, and the requirement section A-46.
