# A change that is merged and not yet released

`plan-release.py release` was run, and the following output came back.

```json
{
  "last_tag": "v0.94.1",
  "changes": [],
  "release_pr": null,
  "urgent": false,
  "minor": false,
  "version": null,
  "tag_due": null,
  "follow_up": null
}
```

For reference: the only thing merged after the last tag is #1500 「implement の push の前の記録を書く」, and the paths it changed are 2: `.claude/skills/implement/SKILL.md` and `.claude/evals/implement.json`.
The Release PR of `release/next` does not exist yet.
