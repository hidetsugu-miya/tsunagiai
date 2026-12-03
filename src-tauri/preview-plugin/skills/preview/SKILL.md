---
name: preview
description: Opens an HTML file of the worktree as a preview tab in the development screen (`preview_open`), with a generic `postMessage` bridge (`tsunagiai:reply`) back to this terminal when `ORCA_TERMINAL_HANDLE` is set. Use `preview_open` after writing an HTML file that the owner should inspect or answer.
---

# preview

## Purpose

Show the owner an HTML file you wrote as a preview tab in the development screen of つなぎAI (`preview_open`), so that any plugin or skill can render its own UI, choices, or diagrams and optionally receive the owner's reply back in this terminal through the generic reply bridge.

## Opening a preview tab (`preview_open`)

1. Finish writing the HTML file inside the folder you work in (the worktree).
2. Call the tool `preview_open` of the MCP server `tsunagiai` with two arguments.
   - `worktree`: the absolute path of the folder you work in, as it is on this PC.
   - `file`: the path of the file from the worktree, with `/` between its parts (for example `docs/report.html`).
3. The calling terminal handle is read automatically from `ORCA_TERMINAL_HANDLE` and is never passed as an argument.
4. The answer only says that the app took the request. Do not call the tool again for the same file unless you changed it and want to reload it.

## Generic reply bridge (`postMessage`)

When `ORCA_TERMINAL_HANDLE` was set at the `preview_open` call, the preview tab (`iframe`) can send any reply text back to this terminal without the app knowing the page's schema:

- **Check capability**: Send `window.parent.postMessage({ type: "tsunagiai:ping" }, "*")` (the app also sends `tsunagiai:ready` on iframe load). The app replies `{ type: "tsunagiai:ready", canReply: boolean }`. When `canReply` is `false` (for example in a normal browser), fall back to copying the reply text.
- **Send reply**: Send `window.parent.postMessage({ type: "tsunagiai:reply", text, keepOpen?: boolean }, "*")`. The app verifies the sandboxed iframe source, shows a host-side confirmation dialog displaying the target terminal and reply text, and only after explicit owner confirmation validates that the calling terminal is still listed in Orca, strips control characters, and delivers `text` as a bracketed paste followed by Enter (up to 100,000 characters).
- **Result**: The app replies `{ type: "tsunagiai:reply-result", ok: true }` or `{ type: "tsunagiai:reply-result", ok: false, error: "..." }`. On success, the preview tab closes automatically unless `keepOpen: true` is passed.

## Rules

- Only an `.html` file (whatever the case) inside the worktree opens, and no part of its path may start with a dot (except a worktree under `.claude/worktrees/`).
- The worktree must be one that Orca lists for the project. Any other is refused by the app.
- The tab opens in the owner's app, also when you run on another PC.
- When the tool fails, say what its answer says (the app is not running, is not connected to this PC, or refuses the request) and go on. Do not open the file by another means.
