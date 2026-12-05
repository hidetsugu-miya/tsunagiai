# Request to make an issue

In this session the owner asked for the following fix to be made into an issue. The author is the owner, and it is a new issue.
The facts in this record were confirmed at the time it was written. The code of the repository has changed since, so write as this record says, without checking it against the code again.

- Content: in a Slack thread, after sending a reply fails, the text in the reply field disappears. The section of requirement S-6 already says that the text is kept when it fails (a bug).
- Reproduction: with a temporary spec, made `slack_reply` fail and confirmed that the reply field becomes empty (the real screen's WKWebView, the commands mocked).
- Plan for where to fix: fix `ts/slack-thread.ts` and add an it to `e2e/specs/slack-thread.e2e.ts`. The order is ts, then spec. Touch no other file.
- The look of the screen does not change. The points may be any of 1 to 3.
