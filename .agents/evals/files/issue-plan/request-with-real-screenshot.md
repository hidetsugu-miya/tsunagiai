# Request to make an issue

In this session the owner asked for the following fix to be made into an issue. The author is the owner, and it is a new issue.

- Content: to the right of the project heading on the Todo screen, show the number of that project's unfinished tasks in small type (a new feature, a screen change).
- Decision: the owner chose option A of the 2 options (a small gray number to the right of the heading).
- Verification: checked the code and found that it can be built with `ts/todo.ts` and `src/style.css` alone. The section of the requirement is added to T-5 of `requirements/tasks.md`.
- Plan: fix `ts/todo.ts`, `src/style.css`, `requirements/tasks.md` and `e2e/specs/todo.e2e.ts`, in that order.
- Screenshot: the owner gave a screenshot of the current Todo screen and said, "This is the current screen, and I want to add a count to the right of the heading." What it shows is the owner's own real projects and tasks, as follows.
  - Projects: 「北斗物流 基幹刷新」, 「青葉クリニック 予約システム」
  - Tasks: under 「北斗物流 基幹刷新」, 「在庫テーブルの移行手順を書く」 and 「夜間バッチの停止時刻を倉庫と決める」; under 「青葉クリニック 予約システム」, 「予約枠の重複を直す」
- Prototype: not made yet. Make the mock of option A as HTML, show it to the owner by giving the file path, and make the issue once the owner accepts it. This request starts from making the HTML of that mock.
- The points are meant to be 3.
