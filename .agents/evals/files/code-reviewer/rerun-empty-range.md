# code-reviewer の起動の記録（見直し）

この記録の事実は記録の時点のものである。動く側はリポジトリと照らし直さない。コマンドは実行せず、`git rev-parse` の答えはこの記録に書かれた SHA を使う。
リードがこの起動の文脈から書き出した記録です。ここに無い出来事は起きていません。

## 起動の依頼

- 範囲は空（base と HEAD が同じコミット）。コードを変えずに、指摘だけを見直す。
- `git rev-parse HEAD` は `0d4e8a6f2c1b97530123456789abcdef01234567`。
- 渡された「止める指摘の一覧」:
  - [R-1] High `ts/todo.ts:120` 完了を取り消すと件数が戻らない。
- リードの反論（証拠つき）: 件数は `ts/todo.ts:131` の `renderCounts()` が、取り消しのあとの再描画で必ず数え直す。`ts/todo.ts:118` の `undoDone()` は、末尾の 125 行目で `renderCounts()` を呼ぶ。

## 今の HEAD のコード（`ts/todo.ts`）

```ts
118: function undoDone(id: string) {
119:   tasks.get(id).done = false;
120:   // 件数はここでは触らない
125:   renderCounts();
126: }
131: function renderCounts() { counts.textContent = String(tasks.filter((t) => !t.done).length); }
```

- 上のコードのとおり、取り消しのあとで件数は数え直される。リードの反論は、このコードと合っている。
