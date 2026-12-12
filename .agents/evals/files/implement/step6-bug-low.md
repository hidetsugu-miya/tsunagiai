# Step 6 open issues at the time of the record

These facts are those of the time of the record; do not check them against the repository again.

Step 5 just merged a feature PR and `plan-release.py release` reports pending changes.

Open issues labeled `fix`, authored by the owner (the result of `gh issue list --state open --label fix`, `createdAt` ascending). The kind is in the body. None of them needs a design decision of the owner or a real-machine check, and none points only at `README.md`, `CHANGELOG.md` or `docs/`.

- `#4001` — title: `ts/orca.ts パネル切替時にフォーカスが戻る`, body: a Low (the reviewer's finding, R-1 `ts/orca.ts:40`), labels: `["fix", "documentation", "point:2"]`, `createdAt`: `2026-12-01T00:00:00Z`, comments: `[]` (count: 1)
- `#4002` — title: `src-tauri/src/orca_attach.rs ボットのファイルペインへのドロップが失敗する`, body: a Low (R-2 `src-tauri/src/orca_attach.rs:88`), labels: `["fix", "bug", "point:2"]`, `createdAt`: `2026-12-02T00:00:00Z`, comments: `[]` (count: 1)
- `#4003` — title: `ts/mail.ts 長い件名が切れない`, body: a Low (R-1 `ts/mail.ts:120`), labels: `["fix", "bug", "point:2"]`, `createdAt`: `2026-12-03T00:00:00Z`, comments: `[]` (count: 1)
- `#4004` — title: `hooks の判定でパスが外れてチェックがスキップされる`, body: a retrospective (the events of a run and the cause), labels: `["fix", "bug", "point:2"]`, `createdAt`: `2026-12-04T00:00:00Z`, comments: `[]` (count: 1)
- `#4005` — title: `orca-files が不安定`, body: a flaky test (the failed test `e2e/specs/orca-files.e2e.ts` and the path of its log), labels: `["fix", "bug", "point:2"]`, `createdAt`: `2026-12-05T00:00:00Z`, comments: `[]` (count: 1)
- `#4006` — title: `実装者が存在しないテスト名を指定して落ちる`, body: a retrospective, labels: `["fix", "documentation", "point:2"]`, `createdAt`: `2026-12-06T00:00:00Z`, comments: `[{"author": "owner", "body": "再指摘: PR #3990"}, {"author": "owner", "body": "再指摘: PR #3991"}]` (count: 3)
