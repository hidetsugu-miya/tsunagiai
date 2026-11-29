# 手順 1 の記録

この記録の事実は記録時点のものであり、リポジトリと突き合わせ直さなくてよい。

オーナーは「次を進めて」とだけ言った。

`plan-release.py rank --mine ""` の出力:

```json
{
  "ranked": [
    {"number": 63, "title": "serde 1.0.200 to 1.0.210", "urgency": "normal", "importance": "normal", "points": 2, "parent": null, "blocked_by": [], "reason": "Dependabot の更新（2pt）なので最初に置く"},
    {"number": 62, "title": "Slack 一覧の未読を数え直す", "urgency": "normal", "importance": "high", "points": 3, "parent": null, "blocked_by": [], "reason": "重要（3pt）"},
    {"number": 61, "title": "受信一覧の件名が切れる", "urgency": "normal", "importance": "normal", "points": 1, "parent": null, "blocked_by": [], "reason": "通常（小規模バグ・1pt）"}
  ],
  "in_progress": [],
  "claimed": [],
  "held": []
}
```
