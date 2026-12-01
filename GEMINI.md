# Antigravity (Gemini) 固有のルール

## 確認用の画面イメージ・レイアウト案・図解は HTML で出す

- オーナーに確認を求めるもの（レイアウト案、issue のプロトタイプ、案の比較、構造の図、検証結果）は、Markdown ファイルや ASCII 図ではなく **HTML** で作成する。
- HTML は gitignored の `tmp/` に置き、`/Applications/tsunagiai.app/Contents/MacOS/tsunagiai-mcp --preview` に stdio で JSON-RPC（`initialize` → `tools/call` の `preview_open` `{worktree, file}`）を送って、つなぎAI のプレビューで開く。
- レイアウト案は **2 パターン** に絞り、推奨を付ける。
- ページは問いに答える最小の図（段階は 10 個以内、各段 1 行）と短い注記だけにし、表や根拠の一覧は求められたときだけ足す。
- 返答は要点とファイルリンクにとどめる。

## サブエージェント起動時の `Model` 指定

- Antigravity は `.agents/agents/*.md` のフロントマター `model:` を自動解釈しないため、`invoke_subagent` を呼ぶ際に親エージェントが明示的に `Model`（`flash_lite` / `flash` / `pro` / `inherit`）を指定する。
- `.agents/agents/*.md` を起動するときの目安:
  - `release-watcher`（`haiku` 相当）・軽量な照合や監視: `Model: "flash"`（定型ポーリングのみなら `"flash_lite"`）
  - `release-preparer`（`sonnet` 相当）: `Model: "flash"`
  - `code-reviewer`・`security-reviewer`・`performance-reviewer`・`release-verifier`・各種 scout（`opus` 相当）: `Model: "inherit"` または `"pro"`

## 実装時は必ず issue を作成する

- このリポジトリで issue を作らずに直接実装に着手することはない。方針が固まったら「issue を作るか／作らず実装するか」を尋ねず、`issue-plan` スキルで issue（`point:5` 以上はサブ issue 分割）を作成する。
