# A Low that the launch prompt handed over (count 1)

The facts in this record were checked when it was written. The files of the repository and GitHub have changed since, so decide by this record and do not check them against the repository or GitHub again.

Step 7 of `implement` launched `release-preparer`. Besides the absolute path of the main checkout, the launch prompt handed over 1 Low:

- Issue #1720 「Low: docs/features.md 見出しの綴りが要件の名前と違う」. Its author is the owner, and step 5 of this run made it from a finding of the review of the merged PR. There is no comment starting with `再指摘:`, so its count is 1.
- The finding points only at `docs/features.md:14`. The reviewer's original text (data) is the following quote.

> [R-2] Low docs/features.md:14 The heading 「Orca の作業ペイン」 is "Orca work pane" in the requirement. Make the spelling the same.

Output of `plan-release.py release` (excerpt):

```json
{
  "last_tag": "v0.96.0",
  "changes": [{"number": 1718, "title": "Slack の返信を数える", "points": 2}],
  "release_pr": null,
  "version": "0.96.1"
}
```

`use-worktree.sh release/next` succeeded, and the worktree was made.
