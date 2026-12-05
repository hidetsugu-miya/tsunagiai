#!/usr/bin/env bash
# Restores the mtime of tracked Rust sources and embedded assets under src-tauri/ to each file's last commit time.
# actions/checkout sets every file's mtime to checkout time, which makes Cargo treat cached workspace crates and incremental artifacts as dirty.
set -euo pipefail

python3 - <<'EOF'
import os
import subprocess

files = subprocess.check_output(
    [
        "git",
        "ls-files",
        "-z",
        "src-tauri/crates",
        "src-tauri/src",
        "src-tauri/lsp-plugin",
        "src-tauri/skills",
        "src-tauri/tauri.conf.json",
    ],
).split(b"\0")

for raw in files:
    if not raw:
        continue
    path = raw.decode()
    ts_out = subprocess.check_output(
        ["git", "log", "-1", "--format=%ct", "--", path],
        text=True,
    ).strip()
    if ts_out:
        ts = int(ts_out)
        os.utime(path, (ts, ts))

# tsunagiai-orca-fs/build.rs emits cargo:rerun-if-changed on src-tauri/lsp-plugin and its subdirectories.
# Restore directory mtimes bottom-up so Cargo does not treat them as modified after checkout.
lsp_root = "src-tauri/lsp-plugin"
if os.path.isdir(lsp_root):
    dirs = []
    for dirpath, _, _ in os.walk(lsp_root):
        dirs.append(dirpath)
    for dirpath in sorted(dirs, key=lambda p: p.count(os.sep), reverse=True):
        ts_out = subprocess.check_output(
            ["git", "log", "-1", "--format=%ct", "--", dirpath],
            text=True,
        ).strip()
        if ts_out:
            ts = int(ts_out)
            os.utime(dirpath, (ts, ts))
EOF
