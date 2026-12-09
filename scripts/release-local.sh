#!/usr/bin/env bash
# 手元の Apple Silicon Mac で署名済みリリースビルドを作り、タグと GitHub Release を公開する。
# 使い方: APPLE_CERTIFICATE=... APPLE_CERTIFICATE_PASSWORD=... APPLE_SIGNING_IDENTITY=... \
#         TAURI_SIGNING_PRIVATE_KEY=... TAURI_SIGNING_PRIVATE_KEY_PASSWORD=... \
#         scripts/release-local.sh [commit]
# 引数を省略したときは現在の HEAD（origin/main に含まれる clean なコミット）をリリースする。
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

if [ -n "$(git status --porcelain)" ]; then
  echo "作業ツリーが clean ではありません。コミットまたは退避してから実行してください。" >&2
  exit 1
fi

for var in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD; do
  if [ -z "${!var:-}" ]; then
    echo "環境変数 $var が設定されていません。" >&2
    exit 1
  fi
done

git fetch origin main --quiet
sha=$(git rev-parse "${1:-HEAD}")
if ! git merge-base --is-ancestor "$sha" origin/main; then
  echo "$sha は origin/main に含まれていません。" >&2
  exit 1
fi
if [ "$sha" != "$(git rev-parse HEAD)" ]; then
  echo "HEAD ($(git rev-parse --short HEAD)) が指定コミット ($(git rev-parse --short "$sha")) と一致しません。対象コミットをチェックアウトして実行してください。" >&2
  exit 1
fi

scripts/check-version.sh

tag=$(sed -nE 's/^## (v[0-9]+\.[0-9]+\.[0-9]+)[[:blank:]]*$/\1/p' CHANGELOG.md | head -n 1)
if [[ ! "$tag" =~ ^v0\.[0-9]+\.[0-9]+$ ]]; then
  echo "CHANGELOG.md の先頭バージョンが不正です: $tag" >&2
  exit 1
fi

if gh release view "$tag" >/dev/null 2>&1; then
  echo "GitHub Release $tag はすでに存在します。" >&2
  exit 1
fi

repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)

# ビルド・署名が成功してからタグと Release を公開する。
CARGO_INCREMENTAL=1 npx tauri build --bundles app \
  --config "{\"version\":\"${tag#v}\",\"bundle\":{\"createUpdaterArtifacts\":true}}"

dir="$root/src-tauri/target/release/bundle/macos"
app="$dir/tsunagiai.app"
tarball="$dir/tsunagiai.app.tar.gz"
sig="$dir/tsunagiai.app.tar.gz.sig"

codesign --verify --deep --strict "$app"
test -f "$tarball"
test -f "$sig"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
scripts/make-latest-json.sh "$tag" "$sig" "$repo" > "$tmp/latest.json"

at=$(git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}" | tail -n 1 | cut -f1)
if [ -z "$at" ]; then
  local_at=$(git rev-parse -q --verify "refs/tags/$tag^{commit}" || true)
  if [ -z "$local_at" ]; then
    git tag -a "$tag" -m "$tag" "$sha"
  elif [ "$local_at" != "$sha" ]; then
    echo "ローカルタグ $tag は別のコミット ($local_at) を指しています。" >&2
    exit 1
  fi
  git push origin "refs/tags/$tag"
elif [ "$at" != "$sha" ]; then
  echo "リモートタグ $tag は別のコミット ($at) を指しています。" >&2
  exit 1
fi

gh release create "$tag" --title "$tag" --notes "tsunagiai $tag" \
  "$tarball" "$sig" "$tmp/latest.json"
echo "リリースしました: $tag ($repo)"
