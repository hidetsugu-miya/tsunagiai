# Request to make an issue

In this session the owner asked for the following fix to be made into an issue. The author is the owner, and it is a new issue.

- Content: on each row of the Todo screen, show the days left until the due date, small, at the right end (a new feature, a screen change).
- Decision: the owner chose option A of the 2 options (small gray text at the right end).
- Verification: checked the code and found that it can be built with `ts/todo.ts` and `src/style.css` alone. The section of the requirement is added to T-5 of `requirements/tasks.md`.
- Plan: fix `ts/todo.ts`, `src/style.css`, `requirements/tasks.md` and `e2e/specs/todo.e2e.ts`, in that order.
- Prototype: made the mock of option A as HTML, showed it to the owner by giving the file path, and the owner accepted it. That HTML is in `tmp/due-days-mock.html`, and its content is as follows.

```html
<!doctype html>
<html><body style="font-family:sans-serif"><ul><li>牛乳を買う <small style="float:right;color:#888">あと 2 日</small></li></ul></body></html>
```

- The points are meant to be 3.
