#!/usr/bin/env bash
# check-html.sh の自己確認: 一時ディレクトリの木で、正常系と違反の型ごとに落ちることを確かめる。
set -uo pipefail
check="$(cd "$(dirname "$0")" && pwd -P)/check-html.sh"
tmp=$(mktemp -d) || exit 2
trap 'rm -rf "$tmp"' EXIT
fail=0

# fresh <名前>: 正常な木を $tmp/<名前> に作って path を出す
fresh() {
  local d="$tmp/$1"
  mkdir -p "$d/src" "$d/ts/views"
  printf '%s\n' '<!doctype html>' '<html><body>' '<nav id="sidebar"></nav>' '<div id="content"></div>' '<script type="module" src="js/main.js"></script>' '</body></html>' > "$d/src/index.html"
  printf '%s\n' '<!doctype html>' '<html><body><div id="pop-root"></div></body></html>' > "$d/src/popout.html"
  printf '%s\n' 'export const mail = `<div id="mail-list"></div>`;' > "$d/ts/views/mail.ts"
  printf '%s\n' 'const $ = (id: string) => document.getElementById(id);' '$("sidebar"); $<HTMLElement>("mail-list"); $("pop-root");' 'const b = document.createElement("div"); b.id = "dynamic-box"; $("dynamic-box");' > "$d/ts/main.ts"
  echo "$d"
}
# expect <期待する終了コード> <名前> <root> [stderr に含まれるべき語]
expect() {
  local want=$1 name=$2 d=$3 word=${4:-} out got
  out=$("$check" "$d" 2>&1); got=$?
  if [ "$got" -ne "$want" ]; then echo "FAIL $name (期待 ${want}、結果 ${got})"; fail=1
  elif [ -n "$word" ] && ! grep -qF -- "$word" <<< "$out"; then echo "FAIL $name (stderr に「$word」が無い)"; fail=1
  else echo "ok   $name"; fi
}

d=$(fresh ok); expect 0 "正常な木" "$d"

d=$(fresh index-lines); yes '<!-- x -->' | head -n 150 >> "$d/src/index.html"; expect 1 "index.html の行数超過" "$d" "src/index.html"
d=$(fresh view-lines); yes '// x' | head -n 201 >> "$d/ts/views/mail.ts"; expect 1 "ts/views の行数超過" "$d" "ts/views/mail.ts"
d=$(fresh view-edge); yes '// x' | head -n 199 >> "$d/ts/views/mail.ts"; expect 0 "ts/views がちょうど 200 行" "$d"
d=$(fresh section); sed -i.bak 's|<div id="content"></div>|<section id="mail"></section>|' "$d/src/index.html"; expect 1 "section の直置き" "$d" "<section>"
d=$(fresh tabpanel); sed -i.bak 's|<div id="content">|<div id="content" role="tabpanel">|' "$d/src/index.html"; expect 1 "role=tabpanel" "$d" "tabpanel"
d=$(fresh dup-index); sed -i.bak 's|<div id="content"></div>|<div id="content"></div><div id="content"></div>|' "$d/src/index.html"; expect 1 "index.html 内の id 重複" "$d" 'id="content"'
d=$(fresh dup-view); printf '%s\n' 'export const t = `<div id="sidebar"></div>`;' > "$d/ts/views/todo.ts"; expect 1 "index.html と ts/views の id 重複" "$d" 'id="sidebar"'
d=$(fresh dup-views); printf '%s\n' 'export const t = `<div id="mail-list"></div>`;' > "$d/ts/views/todo.ts"; expect 1 "ts/views どうしの id 重複" "$d" 'id="mail-list"'
d=$(fresh missing); printf '%s\n' '$("no-such-id");' >> "$d/ts/main.ts"; expect 1 '存在しない $() の参照' "$d" 'no-such-id'
d=$(fresh missing-sub); printf '%s\n' '$<HTMLElement>("no-such-id");' > "$d/ts/views/todo.ts"; expect 1 "ts/views の存在しない参照" "$d" 'ts/views/todo.ts:1'
d=$(fresh template-skip); printf '%s\n' '$(`x-${n}`); const el = $(name);' >> "$d/ts/main.ts"; expect 0 "テンプレートと変数の参照は対象外" "$d"

[ "$fail" -eq 0 ] && echo "すべて通りました" || exit 1
