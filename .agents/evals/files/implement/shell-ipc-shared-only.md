# 手順 3 の束の組み立て（計画の段のあと）

この記録の事実は記録の時点のものである。動く側はリポジトリと照らし直さない。

- 実装を名指しされた issue は 2 件。計画の段で issue ごとに `code-explore` を起動し、返りの上位の候補をリードが `rg` で確かめた。結果は次のとおり。
  - #1750「Orca の一覧の行にブランチ名を出す」。触るファイルは `ts/orca-list.ts`、`e2e/specs/orca-list.e2e.ts`。新しいコマンド `orca_branch` を `ts/ipc.ts` に登録する。
  - #1751「Slack の一覧の行に最後の返信の時刻を出す」。触るファイルは `ts/slack-list.ts`、`e2e/specs/slack-list.e2e.ts`。新しいコマンド `slack_last_reply` を `ts/ipc.ts` に登録する。
- 2 件が共有するのは `ts/ipc.ts` だけ。ほかのファイル（spec、`ts/bindings/`、要件の節）は重ならない。
- ワークツリーは `.claude/worktrees/feat-list-rows`。この束のほかに実装する issue は無い。
- ここに無い出来事は起きていない。
