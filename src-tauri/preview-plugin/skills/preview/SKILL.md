---
name: preview
description: Opens an HTML file of the worktree as a preview window (`preview_open`) or a decision page JSON file in a window of its own whose reply goes back to this terminal (`decision_page_open`). Use `preview_open` after writing an HTML file that the owner should look at, and `decision_page_open` when you wrote a decision page JSON file for the owner to review and answer.
---

# preview

## Purpose

Show the owner either an HTML file you wrote (`preview_open`) or a decision page JSON file (`decision_page_open`), in a window of its own of the app (never as a tab of the development screen), so that the owner does not have to look for the file.

## HTML preview (`preview_open`)

1. Finish writing the HTML file inside the folder you work in (the worktree).
2. Call the tool `preview_open` of the MCP server `tsunagiai` with two arguments.
   - `worktree`: the absolute path of the folder you work in, as it is on this PC.
   - `file`: the path of the file from the worktree, with `/` between its parts (for example `docs/report.html`).
3. The answer only says that the app took the request. Do not wait for anything else, and do not call the tool again for the same file unless you changed it and the owner asks to see it again.

## Decision page (`decision_page_open`)

1. Finish writing the decision page JSON file inside the folder you work in (the worktree).
2. Call the tool `decision_page_open` of the MCP server `tsunagiai` with two arguments.
   - `worktree`: the absolute path of the folder you work in, as it is on this PC.
   - `file`: the absolute path of the decision page JSON file inside the worktree.
3. The calling terminal handle is read automatically from `ORCA_TERMINAL_HANDLE` and is never passed as an argument. The owner's reply will be pasted back into this terminal when the owner submits the page.

## Rules

- For `preview_open`: only an `.html` file (whatever the case) inside the worktree opens, and no part of its path may start with a dot.
- For `decision_page_open`: both `worktree` and `file` must be absolute paths inside Orca's listed repositories/worktrees with no `..` and no `.git` or `.env*`, and `ORCA_TERMINAL_HANDLE` must be set (running inside an Orca terminal).
- The worktree must be one that Orca lists for the project. Any other is refused by the app.
- The window opens in the owner's app, also when you run on another PC.
- When a tool fails, say what its answer says (the app is not running, is not connected to this PC, or refuses the request) and go on. Do not open the file by another means.
