@AGENTS.md

## Claude Code 固有のルール

### 画面イメージ・図解の HTML は `artifact-design` スキルを反映してから開く

- 画面イメージ（UI のモック）、レイアウト案、構造の図などを HTML で作り `preview_open` でつなぎAI に開くときは、次の順を守る。
  1. `artifact-design` スキルを読む。
  2. その指針を HTML に反映する（すでに書いたページも、読んだ後に直す）。
  3. その後で `preview_open` でつなぎAI のプレビューに開く。
- スキルを読む前に書いたページを、そのまま開かない。

