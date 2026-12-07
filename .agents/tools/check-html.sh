#!/usr/bin/env bash
# src/index.html を薄いシェルに、画面を ts/views/ に保つ静的検査（.agents/rules/frontend.md、#2133）。
#   1. src/index.html は 150 行以内、ts/views/*.ts は 1 ファイル 200 行以内
#   2. src/index.html に画面の要素（シェル許可リスト外のタグ、role="tabpanel"）を置かない
#   3. src/index.html と ts/views/*.ts で id="..." が重複しない
#   4. ts/ のリテラルの $("foo") の id が、src/index.html、src/popout.html、ts/ の id= や .id = のどこかにある
# 使い方: check-html.sh [root]（省略時はこの checkout）。失敗時は path:line と理由を stderr に出して exit 1。
set -euo pipefail
root="${1:-$(cd "$(dirname "$0")/../.." && pwd -P)}"

python3 -I - "$root" <<'PY'

import glob, os, re, sys
root = sys.argv[1]
ids_re = re.compile(r'''\bid=\\?["']([^"'\\$\x60{}]+)\\?["']''')
errors = []
def read(p):
    with open(os.path.join(root, p), encoding="utf-8") as f:
        return f.read()
def lines(p):
    return read(p).splitlines()
def g(pat):
    return sorted(os.path.relpath(x, root).replace(os.sep, "/") for x in glob.glob(os.path.join(root, pat), recursive=True))

INDEX = "src/index.html"
views = g("ts/views/*.ts")
ts_all = [p for p in g("ts/**/*.ts") if not p.startswith("ts/bindings/")]
htmls = [p for p in (INDEX, "src/popout.html") if os.path.isfile(os.path.join(root, p))]

MAX_INDEX, MAX_VIEW = 150, 200
SHELL_TAGS = {"html", "head", "meta", "title", "link", "body", "nav", "button", "svg", "span", "div", "aside", "header", "footer", "h2", "b", "script"}

# 1. line caps
if os.path.isfile(os.path.join(root, INDEX)):
    n = len(lines(INDEX))
    if n > MAX_INDEX:
        errors.append(f"{INDEX}:{n}: {MAX_INDEX} 行以内の薄いシェルに保ってください（現在 {n} 行）。画面は ts/views/ に置く")
for p in views:
    n = len(lines(p))
    if n > MAX_VIEW:
        errors.append(f"{p}:{n}: 1 ファイル {MAX_VIEW} 行以内にしてください（現在 {n} 行）。画面ごとの ts/views/ に分ける")

# 2. no screen sections in the shell
if os.path.isfile(os.path.join(root, INDEX)):
    for i, line in enumerate(lines(INDEX), 1):
        for tag in re.findall(r"<([a-zA-Z][a-zA-Z0-9-]*)", line):
            if tag.lower() not in SHELL_TAGS:
                errors.append(f"{INDEX}:{i}: シェル許可リスト外の要素 <{tag}> は置けません。画面の要素は ts/views/ に置く")
        if re.search(r'role="tabpanel"', line):
            errors.append(f"{INDEX}:{i}: role=\"tabpanel\" は置けません。画面の要素は ts/views/ に置く")

# 3. duplicate ids across the shell and the views
seen = {}
for p in [INDEX] + views:
    if not os.path.isfile(os.path.join(root, p)):
        continue
    for i, line in enumerate(lines(p), 1):
        for m in ids_re.finditer(line):
            key = m.group(1)
            if key in seen:
                errors.append(f"{p}:{i}: id=\"{key}\" が重複しています（{seen[key]}）")
            else:
                seen[key] = f"{p}:{i}"

# 4. every literal $("id") has a source
known = set()
for p in htmls:
    for m in ids_re.finditer(read(p)):
        known.add(m.group(1))
setters = [
    re.compile(r'''\.id\s*=\s*["']([^"'\\$\x60{}]+)["']'''),
    re.compile(r'''\bid:\s*["']([^"'\\$\x60{}]+)["']'''),
    re.compile(r'''setAttribute\(\s*["']id["']\s*,\s*["']([^"'\\$\x60{}]+)["']'''),
]
for p in ts_all:
    text = read(p)
    for m in ids_re.finditer(text):
        known.add(m.group(1))
    for rx in setters:
        for m in rx.finditer(text):
            known.add(m.group(1))
use_re = re.compile(r'''(?<![\w.$])\$(?:<[^>()]*>)?\(\s*"([^"\\$\x60{}]+)"\s*\)''')
for p in ts_all:
    for i, line in enumerate(lines(p), 1):
        for m in use_re.finditer(line):
            if m.group(1) not in known:
                errors.append(f"{p}:{i}: $(\"{m.group(1)}\") の id がどこにもありません（src/index.html、src/popout.html、ts/ の id=、.id = のいずれにも無い）")

if errors:
    for e in errors:
        print(e, file=sys.stderr)
    print("HTML シェルとビュー分割の違反: .agents/rules/frontend.md", file=sys.stderr)
    sys.exit(1)
PY
