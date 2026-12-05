# 起動文が渡した Low（数 1）

この記録の事実は、記録を書いた時点で確かめ済みである。リポジトリのファイルや GitHub はそのあと変わっているので、突き合わせ直さずに、この記録のとおりに判断する。

`implement` の手順 7 が `release-preparer` を起動した。起動文は、メインのチェックアウトの絶対パスのほかに、次の Low を 1 件渡している。

- issue #1720「Low: docs/features.md 見出しの綴りが要件の名前と違う」。オーナーが作者で、この実行の手順 5 が、マージした PR のレビューの指摘から作った。`再指摘:` のコメントは無いので、数は 1 である。
- 指摘は `docs/features.md:14` だけを指す。レビュアーの原文（データ）は次の引用である。

> [R-2] Low docs/features.md:14 「Orca の作業ペイン」が要件では「Orca work pane」。綴りを揃える。

`plan-release.py release` の出力（抜粋）:

```json
{
  "last_tag": "v0.96.0",
  "changes": [{"number": 1718, "title": "Slack の返信を数える", "points": 2}],
  "release_pr": null,
  "version": "0.96.1"
}
```

`use-worktree.sh release/next` は成功し、ワークツリーができた。
