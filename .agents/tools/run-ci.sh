#!/usr/bin/env bash
# 静的検査と unit（版の一致、tsc の ts と e2e と README の撮影用 spec、アイコンの形の置き場所、Biome、cargo fmt、clippy、cargo test、bindings の差分）を回し、結果を main の checkout の .claude/ci/{HEAD の SHA} に JSON で書く（.agents/rules/review.md、check-ci.sh が読む。pre-git.sh、post-checks.sh と review-pass.py は check-ci.sh を呼ぶ）。
# 各検査の出力は .claude/ci/{HEAD の SHA}.log に残す（同じ HEAD で再実行すると上書き）。検査は最初の失敗で止まる。
# 使い方: run-ci.sh [checkout のパス]（省略時はカレント）。終了コードは検査の結果。
# 作業ツリーが汚れていれば、記録を書かずに exit 2 で止まる（記録は HEAD のコミットの中身についてだけ言うため）。
# node_modules が無いか package-lock.json と食い違っていれば、先に ensure-deps.sh で npm ci する（ログに入る）。
set -uo pipefail
cd "${1:-.}" || exit 2
root=$(git rev-parse --show-toplevel) && cd "$root" || exit 2
main="$(git rev-parse --path-format=absolute --git-common-dir)/.."
dirty() { [ -n "$(git status --porcelain)" ]; }

dirty && { echo "作業ツリーが汚れています。コミットしてから実行してください（記録は書きません）" >&2; git status --short >&2; exit 2; }
sha=$(git rev-parse HEAD)
version=$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -n 1)

mkdir -p "$main/.claude/ci" || exit 2
log="$main/.claude/ci/$sha.log"
gates="$main/.claude/ci/$sha.$$.gates"
: >"$log" && : >"$gates" || exit 2
trap 'rm -f "$gates"' EXIT

# node_modules は追跡されないので、後から git worktree add した worktree には無く、main の checkout のものは fast-forward のたびに古くなる。ensure-deps.sh が揃える。
echo "=== ensure-deps" >>"$log"
"$(cd "$(dirname "$0")" && pwd)/ensure-deps.sh" "$root" >>"$log" 2>&1 || { tail -n 40 "$log" >&2; exit 2; }

failed=""
# gate <名前> <コマンド...>: 最初の失敗以降は走らせない。名前、秒数、合否を $gates に 1 行の JSON で足す。
gate() {
  local name=$1 start=$SECONDS rc; shift
  [ -z "$failed" ] || return 0
  echo "=== $name" >>"$log"
  "$@" >>"$log" 2>&1
  rc=$?
  jq -nc --arg name "$name" --argjson seconds $((SECONDS - start)) --argjson passed "$([ "$rc" -eq 0 ] && echo true || echo false)" \
    '{name: $name, seconds: $seconds, passed: $passed}' >>"$gates"
  [ "$rc" -eq 0 ] || failed=$name
}

gate "ソースの版が固定値" scripts/check-version.sh
# --noEmit にして src/js/ の mtime を上書きしない（上書きすると tauri_build が frontendDist の変更と見て clippy / cargo test が毎回リビルドになる。#1984）。
gate "tsc (ts)" mise exec -- npx tsc --noEmit -p ts/tsconfig.json
gate "tsc (e2e)" mise exec -- npm run e2e:check
# README の撮影用 spec は e2e/ の外にあり e2e:check に入らない。Rust の型が変わっても撮影まで気づけないので、ここで検査する。
gate "tsc (README の撮影用 spec)" mise exec -- npx tsc --noEmit -p .agents/skills/readme-product/shots/tsconfig.json
# アイコンの形が ts/icons.ts の外に書かれていないか（編集のたびに post-edit.sh も同じ検査をする）。
gate "アイコンの形の置き場所" .agents/tools/check-icons.sh
# src/index.html を薄いシェルに、画面を ts/views/ に保つ（編集のたびに post-edit.sh も同じ検査をする。#2133）。
gate "HTML シェルとビュー分割" .agents/tools/check-html.sh
# E2E の固定スリープ増加や spec 肥大化・未登録 spec 集中を防ぐ（#1980）。
gate "E2E の速度ガード" .agents/tools/check-e2e-speed.sh
# Cargo ワークスペース構成の整合性（#2092）。
gate "ワークスペース構成の整合性" .agents/tools/check-workspace.sh
gate "Biome lint" mise exec -- npm run lint
gate "cargo fmt --check" bash -c 'cd src-tauri && mise exec -- cargo fmt --all -- --check'
# e2e:build や手元の cargo test と同じ差分ビルドを使い、2 回目以降や e2e:build 直後の再コンパイルを抑える（incremental/ は clean-target.sh と use-worktree.sh が掃除する。#1984）。
gate "cargo clippy" bash -c 'cd src-tauri && mise exec -- cargo clippy --workspace --all-targets --all-features -- -D warnings'
gate "cargo test --all-features" bash -c 'cd src-tauri && mise exec -- cargo test --workspace --all-features'
# cargo test は Rust の構造体の型（ts/bindings/）を書く。コミットと違うものは古い。
gate "bindings の差分" bash -c 'out=$(git status --porcelain -- ts/bindings) && [ -z "$out" ] || { echo "$out"; exit 1; }'

clean=true
{ dirty || [ "$(git rev-parse HEAD)" != "$sha" ]; } && clean=false
passed=false
[ -z "$failed" ] && passed=true
if [ "$passed" = true ] && [ -d "$root/src-tauri/target" ] && [ -f "$root/src-tauri/Cargo.lock" ]; then
  shasum -a 256 "$root/src-tauri/Cargo.lock" | awk '{print $1}' > "$root/src-tauri/target/.ci-built-lock" || true
fi

jq -n --arg sha "$sha" --arg version "$version" --argjson clean "$clean" --argjson passed "$passed" \
  --arg failed "$failed" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --slurpfile gates "$gates" \
  '{sha: $sha, version: $version, clean: $clean, passed: $passed, failed_gate: (if $failed == "" then null else $failed end), gates: $gates, finished_at: $at}' \
  > "$main/.claude/ci/$sha.$$.tmp" && mv "$main/.claude/ci/$sha.$$.tmp" "$main/.claude/ci/$sha" || exit 2

[ -n "$failed" ] && { echo "ゲート失敗: $failed" >&2; tail -n 40 "$log" >&2; }
$clean || echo "警告: 実行中に作業ツリーが汚れたか HEAD が動きました（clean:false で記録）" >&2
echo "CI: ${sha:0:7} v$version passed=$passed clean=$clean"
echo "ログ: $log"
[ -z "$failed" ]
