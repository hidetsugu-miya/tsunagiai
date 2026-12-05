#!/usr/bin/env bash
# Checks that src-tauri/'s Cargo workspace layout stays intact (#2092, #2114):
# 1. Every directory under src-tauri/crates/ is listed in src-tauri/Cargo.toml [workspace] members (and vice versa).
# 2. Every member crate's Cargo.toml keeps version = "0.0.0".
# 3. No member crate places #[tauri::command] directly in src/lib.rs (Tauri v2 E0255).
# 4. src-tauri/src/ keeps only the thin shell allowlist; new modules must live under src-tauri/crates/tsunagiai-*.
# 5. src-tauri/src/bin/tsunagiai-mcp.rs stays a thin wrapper (<= 20 lines); MCP logic belongs in crates/tsunagiai-mcp.
set -euo pipefail

root="${1:-$(git rev-parse --show-toplevel)}"

python3 - "$root" <<'PY'
import os
import re
import sys
import tomllib

root = sys.argv[1]
tauri = os.path.join(root, "src-tauri")
root_cargo = os.path.join(tauri, "Cargo.toml")
crates_dir = os.path.join(tauri, "crates")
src_dir = os.path.join(tauri, "src")

errors = []

with open(root_cargo, "rb") as f:
    manifest = tomllib.load(f)

members = manifest.get("workspace", {}).get("members", [])
member_crates = {m.removeprefix("crates/") for m in members if m.startswith("crates/")}

actual_crates = set()
if os.path.isdir(crates_dir):
    for entry in os.listdir(crates_dir):
        full = os.path.join(crates_dir, entry)
        if os.path.isdir(full) and not entry.startswith("."):
            actual_crates.add(entry)

for missing in sorted(actual_crates - member_crates):
    errors.append(
        f"src-tauri/crates/{missing} が src-tauri/Cargo.toml の [workspace] members に未登録です"
    )
for extra in sorted(member_crates - actual_crates):
    errors.append(
        f"src-tauri/Cargo.toml の [workspace] members に存在しない crates/{extra} があります"
    )

for crate in sorted(actual_crates):
    cpath = os.path.join(crates_dir, crate, "Cargo.toml")
    if not os.path.isfile(cpath):
        errors.append(f"src-tauri/crates/{crate}/Cargo.toml がありません")
        continue
    with open(cpath, "rb") as f:
        cm = tomllib.load(f)
    ver = cm.get("package", {}).get("version")
    if ver != "0.0.0":
        errors.append(
            f"src-tauri/crates/{crate}/Cargo.toml の version は 0.0.0 固定です（現在: {ver!r}）"
        )
    lib_rs = os.path.join(crates_dir, crate, "src", "lib.rs")
    if os.path.isfile(lib_rs):
        lines = open(lib_rs, encoding="utf-8").read().splitlines()
        code = "\n".join(l for l in lines if not l.lstrip().startswith("//"))
        if re.search(r"#\s*\[\s*tauri::command\b", code):
            errors.append(
                f"src-tauri/crates/{crate}/src/lib.rs に #[tauri::command] を直接置けません（サブモジュールに置いてください）"
            )

allowed_root_files = {
    "auth.rs",
    "lib.rs",
    "main.rs",
    "side_menu.rs",
    "todoist.rs",
    "update.rs",
    "bin/tsunagiai-mcp.rs",
}
if os.path.isdir(src_dir):
    for dirpath, dirnames, filenames in os.walk(src_dir):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for fname in sorted(filenames):
            if fname.startswith("."):
                continue
            rel = os.path.relpath(os.path.join(dirpath, fname), src_dir).replace(os.sep, "/")
            if rel not in allowed_root_files:
                errors.append(
                    f"src-tauri/src/{rel} は配置不可です（src-tauri/src/ は薄いシェル専用のため、新規・切り出し済みモジュールは src-tauri/crates/tsunagiai-* に置いてください）"
                )

mcp_bin = os.path.join(src_dir, "bin", "tsunagiai-mcp.rs")
if os.path.isfile(mcp_bin):
    mcp_lines = len(open(mcp_bin, encoding="utf-8").read().splitlines())
    if mcp_lines > 20:
        errors.append(
            f"src-tauri/src/bin/tsunagiai-mcp.rs は薄いラッパー（20 行以内、現在 {mcp_lines} 行）に保ち、実装は src-tauri/crates/tsunagiai-mcp に書いてください"
        )

if errors:
    for e in errors:
        print(f"ワークスペース構成違反: {e}", file=sys.stderr)
    sys.exit(1)
PY
