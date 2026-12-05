# improvement-proposal の候補（手順 6 まで終え、手順 7 で「AI が決める issue」に振り分けた）

`refactor-scout` の候補を、リードが一次情報で確かめ済み。

- 題の案：Slack の時刻の書式を 1 か所にまとめる
- 問題：`ts/slack-list.ts` と `ts/slack-thread.ts` に、同じ時刻の書式の関数が 2 つある。
- 方向：Rust の純粋関数 1 つにまとめ、両方から使う。振る舞いは変えない。
- 計画：1. `src-tauri/src/slack.rs` に関数とテストを足す。2. `ts/slack-list.ts` と `ts/slack-thread.ts` をそれに替える。ほかのファイルは触れない。
- 振り分けの理由：振る舞いを保つ refactoring で、オーナーが見るものを変えない。
- ポイントの理由：2 つの画面のモジュールと 1 つの Rust モジュールに触れる。
