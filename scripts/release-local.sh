#!/usr/bin/env bash
# 手元の Apple Silicon Mac で署名済みリリースビルドを作り、タグと GitHub Release を公開する。
# 使い方: scripts/release-local.sh [commit]
# 署名の 5 つの値（APPLE_CERTIFICATE、APPLE_CERTIFICATE_PASSWORD、APPLE_SIGNING_IDENTITY、TAURI_SIGNING_PRIVATE_KEY、TAURI_SIGNING_PRIVATE_KEY_PASSWORD）は、
# 環境変数になければ、オーナーのアカウントの op で項目 tsunagiai-release から読む。
# 引数を省略したときは現在の HEAD（origin/main に含まれる clean なコミット）をリリースする。
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

if [ -n "$(git status --porcelain)" ]; then
  echo "作業ツリーが clean ではありません。コミットまたは退避してから実行してください。" >&2
  exit 1
fi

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

# このチェックアウトはリリースのときにしか更新しないので、node_modules が package-lock.json とずれていることがある。
# npm ci の install script に署名の値を見せないため、値を読む前に、値を外した環境で揃える。
env -u APPLE_CERTIFICATE -u APPLE_CERTIFICATE_PASSWORD -u APPLE_SIGNING_IDENTITY -u TAURI_SIGNING_PRIVATE_KEY -u TAURI_SIGNING_PRIVATE_KEY_PASSWORD \
  .agents/tools/ensure-deps.sh "$root"

# 保管庫は指定しない。開発機のサービスアカウント（--vault が要る）が読めない保管庫に置いてあり、その名前をここに書かないため (#2539)。
for var in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD; do
  if [ -z "${!var:-}" ]; then
    value=$(op item get tsunagiai-release --fields "label=$var" --reveal --format json | jq -r '.value // empty') || value=""
    if [ -z "$value" ]; then
      echo "op で tsunagiai-release の $var を読めませんでした。" >&2
      exit 1
    fi
    export "$var=$value"
  fi
done
unset value

tmp=$(mktemp -d)
keychain="$tmp/sign.keychain-db"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# ビルド・署名が成功してからタグと Release を公開する。
# 既定の優先度と全コアで動かさないのは、アプリのある Mac でオーナーがほかの作業をしながら実行するため (#2559)。
# taskpolicy -b は子プロセス（cargo と rustc）にも引き継がれる。CARGO_BUILD_JOBS が環境変数にあればそれを使う。
jobs=${CARGO_BUILD_JOBS:-$(( $(sysctl -n hw.ncpu) / 2 ))}
[ "$jobs" -ge 1 ] || jobs=1
CARGO_INCREMENTAL=1 CARGO_BUILD_JOBS="$jobs" taskpolicy -b npx tauri build --bundles app \
  --config "{\"version\":\"${tag#v}\",\"bundle\":{\"createUpdaterArtifacts\":true}}"

dir="$root/src-tauri/target/release/bundle/macos"
app="$dir/tsunagiai.app"
mcp="$app/Contents/MacOS/tsunagiai-mcp"
tarball="$dir/tsunagiai.app.tar.gz"
sig="$dir/tsunagiai.app.tar.gz.sig"

# Tauri の署名は designated requirement が証明書の名前 (CN) を指定する形になる。
# 証明書が替わるとキーチェーンの許可が外れるので、Team ID (OU) を指定する形に署名し直す (#2410)。
# 識別子と Team ID は Tauri が署名した結果から読み、手書きの値は持たない。
sign_info() { codesign -dvv "$1" 2>&1 | sed -n "s/^$2=//p" | head -n 1; }
team=$(sign_info "$app" TeamIdentifier)
app_id=$(sign_info "$app" Identifier)
mcp_id=$(sign_info "$mcp" Identifier)
if [ -z "$team" ] || [ "$team" = "not set" ] || [ -z "$app_id" ] || [ -z "$mcp_id" ]; then
  echo "Tauri が署名したアプリから Team ID と識別子を読めませんでした。" >&2
  exit 1
fi
# 元の署名に合わせて、安全なタイムスタンプは元の署名にあるときだけ付ける。
stamp=()
original=$(codesign -dvv "$app" 2>&1)
if grep -q '^Timestamp=' <<< "$original"; then
  stamp=(--timestamp)
fi

# Tauri の一時キーチェーンはビルドの終わりに消えるので、再署名用に自前の一時キーチェーンへ証明書を入れる。
# キーチェーンのパスワードは使い捨てで、証明書のパスワードは画面にもログにも出さない。
keychain_password=$(uuidgen)
p12="$tmp/certificate.p12"
printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$p12"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
rm -f "$p12"
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null

# 先に tsunagiai-mcp、後にアプリに署名する。アプリの署名が中身の封印を作り直すため。
resign() {
  codesign --force --keychain "$keychain" --sign "$APPLE_SIGNING_IDENTITY" \
    --identifier "$1" --options runtime --preserve-metadata=entitlements ${stamp[@]+"${stamp[@]}"} \
    -r="designated => identifier \"$1\" and anchor apple generic and certificate leaf[subject.OU] = \"$team\"" \
    "$2"
}
resign "$mcp_id" "$mcp"
resign "$app_id" "$app"

codesign --verify --deep --strict "$app"
for target in "$app" "$mcp"; do
  codesign --verify --strict -R="anchor apple generic and certificate leaf[subject.OU] = \"$team\"" "$target"
  requirement=$(codesign -d -r- "$target" 2>&1)
  if ! grep -qF "certificate leaf[subject.OU] = \"$team\"" <<< "$requirement" || grep -qF 'subject.CN' <<< "$requirement"; then
    echo "$target の designated requirement が Team ID を指定する形になっていません。" >&2
    exit 1
  fi
  details=$(codesign -dvv "$target" 2>&1)
  if ! grep -q '^CodeDirectory .*flags=.*runtime' <<< "$details"; then
    echo "$target の署名から hardened runtime が外れています。" >&2
    exit 1
  fi
done

# 署名し直したアプリで、更新用の tar.gz と .sig を作り直す（中身の先頭は tsunagiai.app/）。
rm -f "$tarball" "$sig"
COPYFILE_DISABLE=1 tar -czf "$tarball" -C "$dir" tsunagiai.app
listing=$(tar -tzf "$tarball")
if [ "$(sed -n 1p <<< "$listing")" != "tsunagiai.app/" ] || grep -q '/\._' <<< "$listing"; then
  echo "$tarball の中身が想定の形ではありません。" >&2
  exit 1
fi
# 鍵とパスワードは TAURI_SIGNING_PRIVATE_KEY と TAURI_SIGNING_PRIVATE_KEY_PASSWORD から読ませる（引数に出さない）。
npx tauri signer sign --app-version "${tag#v}" "$tarball"
test -f "$tarball"
test -f "$sig"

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
