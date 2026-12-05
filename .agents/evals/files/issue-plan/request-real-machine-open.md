# Request to make an issue

In this session the owner asked for the following fix to be made into an issue. The author is the owner, and it is a new issue.

- Content: in the Orca file pane, dragging a file onto a row and dropping it sometimes does nothing (the section of A-47 already says that dropping imports it. It is a bug).
- What was investigated: the `drop` handler at `ts/orca-files.ts:210` returns doing nothing when `dataTransfer.files` is empty. WebdriverIO of E2E cannot cause a real file drag of the WKWebView, so the reproduction has not been taken in E2E.
- Plan for where to fix: fix `ts/orca-files.ts`. But the condition under which `dataTransfer.files` becomes empty cannot be known without dropping a file from Finder in the real WKWebView on a real machine. The AI cannot run this real-machine operation itself.
- The look of the screen does not change.
