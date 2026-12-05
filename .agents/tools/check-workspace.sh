#!/usr/bin/env bash
# Checks that src-tauri/'s Cargo workspace layout stays intact (#2092):
# 1. Every directory under src-tauri/crates/ is listed in src-tauri/Cargo.toml [workspace] members (and vice versa).
# 2. Every member crate's Cargo.toml keeps version = "0.0.0".
# 3. No member crate places #[tauri::command] directly in src/lib.rs (Tauri v2 E0255).
# 4. No extracted service module is recreated under src-tauri/src/.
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
        text = open(lib_rs, encoding="utf-8").read()
        if re.search(r"#\s*\[\s*tauri::command\b", text):
            errors.append(
                f"src-tauri/crates/{crate}/src/lib.rs に #[tauri::command] を直接置けません（サブモジュールに置いてください）"
            )

extracted_files = [
    "accounts.rs",
    "app_log.rs",
    "calendar.rs",
    "database.rs",
    "disk_cache.rs",
    "gmail.rs",
    "icloud.rs",
    "identity.rs",
    "image_senders.rs",
    "images.rs",
    "jira.rs",
    "keychain.rs",
    "mail.rs",
    "mail_address.rs",
    "mail_attach.rs",
    "mail_send.rs",
    "markdown_patch.rs",
    "notion.rs",
    "sentry.rs",
    "slack.rs",
    "slack_blocks.rs",
    "slack_emoji.rs",
    "slack_markdown.rs",
    "slack_mrkdwn.rs",
]
for name in extracted_files:
    if os.path.exists(os.path.join(src_dir, name)):
        errors.append(
            f"src-tauri/src/{name} は src-tauri/crates/ へ切り出し済みのため再作成できません"
        )

if errors:
    for e in errors:
        print(f"ワークスペース構成違反: {e}", file=sys.stderr)
    sys.exit(1)
PY
