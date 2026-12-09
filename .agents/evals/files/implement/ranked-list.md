# Record of step 1

The owner said only "go on to the next" (「次を進めて」).

Output of `plan-release.py snapshot` (excerpt):

```json
[{"number":63,"title":"serde 1.0.200 to 1.0.210","labels":["dependencies","point:2"],"points":2},{"number":62,"title":"Slack 一覧の未読を数え直す","labels":["point:3"],"points":3},{"number":61,"title":"受信一覧の件名が切れる","labels":["bug","point:1"],"points":1}]
```

Return of issue-ranker:

```json
{"ranked":[{"number":63,"blocked_by":[],"reason":"Dependabot の更新なので最初に置く"},{"number":61,"blocked_by":[],"reason":"1 点の bug なので前に置く"},{"number":62,"blocked_by":[],"reason":"bug ではないので、点数の順で bug の後に置く"}]}
```

The `claimed` and `held` of `next` are empty.
