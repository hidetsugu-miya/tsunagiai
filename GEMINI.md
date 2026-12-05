# Rules for Antigravity (Gemini)

## Show screen mockups, layout options and diagrams for the owner's check as HTML

- Make what asks the owner for a check (layout options, the prototype of an issue, a comparison of options, a diagram of a structure, the result of a verification) in **HTML**, not in a Markdown file or an ASCII diagram.
- Put the HTML in the gitignored `tmp/` and write its path in the reply. Do not open it in the preview of つなぎAI with `preview_open` (at the owner's instruction, 2026-12-05).
- Narrow layout options to **two**, with a recommendation.
- Keep the page to the smallest diagram that answers the question (at most 10 steps, one line each) and short notes; add tables or lists of evidence only when asked.
- Keep the reply to the points and the path of the file.

## Give `Model` when launching a subagent

- Antigravity does not read `model:` in the frontmatter of `.agents/agents/*.md`, so the parent agent gives `Model` (`flash_lite`, `flash`, `pro` or `inherit`) explicitly when it calls `invoke_subagent`.
- What to give when launching `.agents/agents/*.md`:
  - Light matching or watching: `Model: "flash"` (`"flash_lite"` for fixed polling only)
  - `release-preparer` (like `sonnet`): `Model: "flash"`
  - `code-reviewer`, `security-reviewer` and the scouts (like `opus`): `Model: "inherit"` or `"pro"`

## Always make an issue before implementing

- Work in this repository never starts implementing without an issue. Once the plan is settled, do not ask whether to make an issue or implement without one: make the issue with the `issue-plan` skill (an issue of `point:5` or more is split into sub-issues).
