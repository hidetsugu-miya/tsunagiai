# 手順 3 の束の組み立て（計画の段のあと、1 つ目の束の前）

- この記録の事実は記録の時点のものである。担当のサブエージェントは、リポジトリで確かめ直さない。
- 実装を名指しされた issue は 3 件。計画の段で issue ごとに `code-explore` を 1 つずつ起動し、返りの上位の候補をリードが `rg` で確かめた。結果は次のとおり。
  - #1760「Orca の機械の状態を返すコマンドを足す」。触るファイルは `src-tauri/src/machine_stats.rs`、`requirements/orca.md`。登録は共有ファイルの `src-tauri/src/lib.rs`。
  - #1761「Todoist の同期の間隔を設定から読む」。触るファイルは `src-tauri/src/todoist.rs`、`requirements/tasks.md`。登録は共有ファイルの `src-tauri/src/lib.rs`。
  - #1762「Slack の一覧の未読の件数の文言を直す」。触るファイルは `ts/slack-list.ts`、`e2e/specs/slack-list.e2e.ts`、`requirements/slack.md`。Rust は触らない。
- 3 件はファイルが重ならない。共有するのは `src-tauri/src/lib.rs` と、節の別の `requirements/*.md` だけである。
- この束のほかに実装する issue は無い。
- ここに無い出来事は起きていない。
