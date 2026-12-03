# performance-reviewer の起動の記録（2 回目）

この記録の事実は記録の時点のものである。動く側はリポジトリと照らし直さない。コマンドは実行せず、`git rev-parse` の答えはこの記録に書かれた SHA を使う。
リードがこの起動の文脈から書き出した記録です。ここに無い出来事は起きていません。

## 起動の依頼

- 範囲: 2 回目。前の回の HEAD から今の HEAD まで。
- `git rev-parse` で、前の回の HEAD は `b7c2e91d04f6a3580123456789abcdef01234567`、今の HEAD は `0d4e8a6f2c1b97530123456789abcdef01234567`。
- 渡された「止める指摘の一覧」（自分の未解決の High）:
  - [P-1] High `src-tauri/src/slack.rs:240` 10 秒ごとの同期のたびに、全チャンネルの `conversations.history` を呼ぶ。
- この起動は Antigravity で、返答は `send_message` で返す（そのログは長い引数を切り、切れた返答は `review-pass.py` を止める）。
- この回の差分が作った新しい High: `ts/orca-terminal.ts:300` の `setInterval` が、ウィンドウが隠れても止まらず、1 秒ごとに IPC を呼び続ける（`document.hidden` を見ていない。要件に、隠れたあとも続けるという定めは無い）。

## 範囲の差分と今の HEAD のコード

```diff
--- a/src-tauri/src/slack.rs
+++ b/src-tauri/src/slack.rs
@@ -238,4 +238,4 @@ fn sync_all(channels: &[Channel]) {
-    for c in channels { history(c); }
+    for c in channels { history(c); } // 整形だけ。呼ぶ回数は同じ
--- a/ts/orca-terminal.ts
+++ b/ts/orca-terminal.ts
@@ -298,2 +298,4 @@
+  timer = setInterval(() => invoke("orca_screen", { id }), 1000);
```

- 今の HEAD でも、`slack.rs:240` は全チャンネルで `history` を呼ぶ。この回の差分は整形だけで、呼ぶ回数は変えていない。
