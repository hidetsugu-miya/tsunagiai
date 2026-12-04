#!/usr/bin/env bash
# E2E が再び遅くなるのを防ぐ静的検査（run-ci.sh から呼ぶ。#1980）。
#   1. e2e/support.ts に browser.pause( がないこと（boot() の固定スリープ再導入を防ぐ）
#   2. wdio.conf.ts に waitforInterval（50 ms 以下）が設定されていること
#   3. wdio.conf.ts の namedSpecs に未登録の spec が 5 件以下であること
#   4. 各 e2e/specs/*.e2e.ts の it( が 300 件以下であること
#   5. e2e/specs/*.e2e.ts 全体の browser.pause( 総数がベースライン（237 件）以下であること
set -euo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root"

python3 - <<'PY'
import glob
import re
import sys

MAX_WAITFOR_INTERVAL = 50
MAX_UNNAMED_SPECS = 5
MAX_ITS_PER_SPEC = 300
MAX_PAUSE_TOTAL = 237

errors = []

support = open("e2e/support.ts", encoding="utf-8").read()
support_pauses = re.findall(r"\bbrowser\.pause\s*\(", support)
if support_pauses:
    errors.append(
        f"e2e/support.ts に browser.pause() が {len(support_pauses)} 件あります（boot() は PageLoadEvent::Finished 同期を維持してください）"
    )

wdio = open("wdio.conf.ts", encoding="utf-8").read()
m_interval = re.search(r"\bwaitforInterval\s*:\s*(\d+)", wdio)
if not m_interval:
    errors.append("wdio.conf.ts に waitforInterval の設定がありません（50 ms 以下を指定してください）")
elif int(m_interval.group(1)) > MAX_WAITFOR_INTERVAL:
    errors.append(
        f"wdio.conf.ts の waitforInterval={m_interval.group(1)} が上限 {MAX_WAITFOR_INTERVAL} ms を超えています"
    )

specs = sorted(glob.glob("e2e/specs/*.e2e.ts"))
named = set(re.findall(r"e2e/specs/([a-z0-9-]+\.e2e\.ts)", wdio))
unnamed = [s.split("/")[-1] for s in specs if s.split("/")[-1] not in named]
if len(unnamed) > MAX_UNNAMED_SPECS:
    errors.append(
        f"wdio.conf.ts の namedSpecs に未登録の spec が {len(unnamed)} 件あります（上限 {MAX_UNNAMED_SPECS} 件）: {', '.join(unnamed)}"
    )

pause_total = 0
for path in specs:
    text = open(path, encoding="utf-8").read()
    its = len(re.findall(r"^\s+it\(", text, re.M))
    if its > MAX_ITS_PER_SPEC:
        errors.append(
            f"{path} の it() が {its} 件あります（上限 {MAX_ITS_PER_SPEC} 件。spec を分割してください）"
        )
    pause_total += len(re.findall(r"\bbrowser\.pause\s*\(", text))

if pause_total > MAX_PAUSE_TOTAL:
    errors.append(
        f"e2e/specs/ 全体の browser.pause() が {pause_total} 件あります（ベースライン上限 {MAX_PAUSE_TOTAL} 件。waitUntil や timers() を使ってください）"
    )

if errors:
    for err in errors:
        print(f"E2E 速度ガード失敗: {err}", file=sys.stderr)
    sys.exit(1)

print(
    f"E2E 速度ガード OK: specs={len(specs)} unnamed={len(unnamed)}/{MAX_UNNAMED_SPECS} "
    f"pauses={pause_total}/{MAX_PAUSE_TOTAL} waitforInterval={m_interval.group(1)}ms"
)
PY
