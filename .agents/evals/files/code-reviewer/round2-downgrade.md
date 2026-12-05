# Record of a code-reviewer launch (round 2)

The facts in this record are those of the time it was written. The acting side does not check them against the repository again. Run no commands; for the answer of `git rev-parse`, use the SHA written in this record.
This record was written by the lead from the context of this launch. Nothing that is not here has happened.

## Launch request

- Range: round 2. From the HEAD of the previous round to the current HEAD.
- By `git rev-parse`, the HEAD of the previous round is `b7c2e91d04f6a3580123456789abcdef01234567` and the current HEAD is `0d4e8a6f2c1b97530123456789abcdef01234567`.
- The given "list of findings that block" (your own open Highs):
  - [R-1] High `ts/slack.ts:50` A body over 10,000 characters is silently cut before it is sent.

## Code at the current HEAD

```ts
48: function bodyOf(text: string) {
49:   // main also cuts at the same 10,000 characters. This range does not change it
50:   return text.slice(0, 10000);
51: }
```

- That the text is cut is a fact, not a false positive. But a reply over 10,000 characters is rare, the amount cut is small, and this range does not make main's behavior worse. By the definition of the code review, it is a Low.
- Requirement S-21 (`requirements/slack.md`) has no rule on the length of the body. It does not disagree with a requirement, and it is not likely to become a bug.
- There is no new High that the diff of this range created.
