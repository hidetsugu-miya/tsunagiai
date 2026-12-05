# Request to make an issue

In this session the owner asked for the following fix to be made into an issue. The author is the owner, and it is a new issue.
The facts in this record were confirmed at the time it was written. The code of the repository has changed since, so write as this record says, without checking it against the code again.

- Content: shorten the interval of the LaunchAgent that refetches the AI usage from 10 minutes to 3 minutes. The owner decided in the session, "shorten it to about 3 minutes" (a spec change).
- What was investigated: the interval is `START_INTERVAL_SECS = 600` in `src-tauri/src/ai_usage.rs`, and it becomes `StartInterval` of the plist. The screen only rereads every 60 seconds.
- Plan for where to fix: the constant in `src-tauri/src/ai_usage.rs` and its test, and the item of A-48 in `requirements/constraints.md`. The order is code, test, document.
- The look and layout of the screen do not change. The owner said to set the importance to high. The points may be any of 1 to 3.
