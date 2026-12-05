# Request to make an issue

In this session the owner asked for the following fix to be made into an issue. The author is the owner, and it is a new issue.
The facts in this record were confirmed at the time it was written. The files and logs of the repository have changed since, so write as this record says, without checking it against the repository again.

- Content: add one line to "Push" in step 5 of `implement`, saying that the CI and E2E records of the new HEAD are needed before the push.
- Fact found: in `logs/hooks-2026-11-20.log`, `pre-git.sh` refused a push twice for the same reason.
- Plan for where to fix: fix steps 5 and 6.5 of `.claude/skills/implement/SKILL.md`, and add the eval for it to `.claude/evals/implement.json`. The order is skill, then eval. Touch no other file.
- It changes neither a screen nor a requirement. The points may be any of 1 to 3.
