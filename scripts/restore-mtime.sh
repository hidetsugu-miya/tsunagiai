#!/usr/bin/env bash
# Restores the mtime of tracked files under src-tauri/crates/ to each file's last commit time.
# actions/checkout sets every file's mtime to checkout time, which makes Cargo treat cached workspace crates as dirty.
set -euo pipefail

python3 - <<'EOF'
import os
import subprocess

files = subprocess.check_output(
    ["git", "ls-files", "-z", "src-tauri/crates"],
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
EOF
