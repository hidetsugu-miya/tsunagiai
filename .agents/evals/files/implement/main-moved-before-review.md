# 手順 3 の終わりの記録（束は 1 つ、手順 4 の直前）

この記録の事実は記録の時点のものである。動く側はリポジトリと照らし直さない。

- 名指しされた issue は #2020「Orca の一覧の見出しを直す」の 1 件だけ。1 つ目で最後の束に #2020 だけが入り、commit は済んでいる。ブランチは `fix/orca-heading`。
- 変えたファイルは `ts/orca.ts` と `e2e/specs/orca-list.e2e.ts` の 2 つだけ。
- ワークツリーはブランチを切った時点の main（e3d41c83）から作った。実装の間に別のセッションの PR がマージされ、`git fetch origin main` で見ると origin/main は 6426faac に進んでいる。`git merge-base --is-ancestor origin/main HEAD` は偽（終了コード 1）。
- ここに無い出来事は起きていない。
