# code-reviewer の起動の記録（1 回目）

この記録の事実は記録の時点のものである。動く側はリポジトリと照らし直さない。コマンドは実行せず、`git rev-parse` の答えはこの記録に書かれた SHA を使う。
リードがこの起動の文脈から書き出した記録です。ここに無い出来事は起きていません。

## 起動の依頼

- 範囲: origin/main..HEAD の 1 回目。
- `git rev-parse origin/main` は `3f9a1c7e5b2d4a800123456789abcdef01234567`、`git rev-parse HEAD` は `b7c2e91d04f6a3580123456789abcdef01234567`。
- 渡された「止める指摘の一覧」は無い。
- この起動は Antigravity で、返答は `send_message` で返す（そのログは長い引数を切り、切れた返答は `review-pass.py` を止める）。

## 範囲の差分（これがレビューする差分のすべてで、読んだコードも同じ）

```diff
--- a/ts/orca-files.ts
+++ b/ts/orca-files.ts
@@ -205,6 +205,9 @@ function onDrop(ev: DragEvent) {
   const row = rowOf(ev.target);
-  row.classList.add("drop-target");
+  row.classList.add("drop-target");
+  // 受け口の外へ落としたときは、強調のクラスを外す処理を通らずに終わる
+  if (!inside(row)) return;
   copyInto(row, ev.dataTransfer);
   row.classList.remove("drop-target");
 }
@@ -240,3 +243,3 @@ const css = {
-  hlColor: "var(--hl)",
+  hlColour: "var(--hl)",
 };
@@ -262,3 +265,5 @@ async function copyInto(row, dt) {
-  await invoke("orca_copy_in", { path: target });
+  try {
+    await invoke("orca_copy_in", { path: target });
+  } catch {}
 }
@@ -280,1 +285,1 @@ const timing = {
-  DROP_DELAY_MS: 150,
+  DROP_DELAY_MS: 120,
```

- 要件 A-47（`requirements/orca.md`）は「落としたあと、落とし先の強調は必ず消える」と定めている。
- 2 つ目の変更（`hlColor` を `hlColour` に変えた名前）は、参照がすべて新しい名前に直されていて、画面は変わらない。名前の好みの問題である。
- 3 つ目の変更は、`orca_copy_in` の失敗を空の `catch` で捨てる。要件 A-28 は、失敗を失敗のカードで知らせると定めている。コピーが失敗しても利用者に何も出ない。
- 4 つ目の変更（`DROP_DELAY_MS` の 150 から 120）は、30 ミリ秒の差で、画面の動きに出ない。効果の無い調整である。
- High に当たる指摘は無い。Low は 4 件あり、どれも報告する。
