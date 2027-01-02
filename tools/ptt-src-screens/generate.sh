#!/bin/sh
# 從 upstream pttbbs 原始碼產生畫面 fixture（場景表見 scenes.mjs）。
# 用法：sh tools/ptt-src-screens/generate.sh <pttbbs 目錄>   （預設 3rd_script/pttbbs）
# 產出：tests/unit/fixtures/ptt_src_screens/<場景>.json
# exit 2 ＝ build／driver 環境問題（不是本專案解析器壞）。
set -u
# The status bar renders the fixed clock in local time. Pin UTC so local runs
# reproduce CI's fixtures instead of reporting a timezone shift as a change.
export TZ=UTC
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
P=$(cd "${1:-$ROOT/3rd_script/pttbbs}" && pwd) || exit 2
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
# Upstream's build runs `python` (common/sys/big5.c); supply it where only python3 exists.
if ! command -v python >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  mkdir "$OUT/bin" && ln -s "$(command -v python3)" "$OUT/bin/python" || exit 2
  PATH="$OUT/bin:$PATH"
  export PATH
fi

# upstream 的 sample conf 補上 PTT 實跑、sample 沒開的兩項：
#   USE_PFTERM：vtuikit 無條件呼叫 pfterm 的 grayout_rect；
#   USE_PMORE：沒開時 more() 是 more.c 的 minimore，狀態列「瀏覽 P.1」不是 PTT 的 pmore 狀態列。
cp "$P/sample/pttbbs.conf" "$P/pttbbs.conf" &&
  printf '\n#define USE_PFTERM\n#define USE_PMORE\n' >> "$P/pttbbs.conf" || exit 2
# Upstream's own makefiles set the flags, include paths and libraries, and driver.mk
# links the driver with those of mbbsd, so that this script has no list of them to keep.
# In the environment EXT_CFLAGS adds to upstream's (as an argument of make it would
# replace them): newer clang versions warn about more, and upstream builds with -Werror.
export EXT_CFLAGS=-Wno-error
# Upstream's default is the home of whoever builds. Of files the screens need none at an
# absolute path, so give them one that is on no machine.
export BBSHOME=/nonexistent/bbs
build() { make -j8 -C "$@" >>"$OUT/build.log" 2>&1 || { tail -60 "$OUT/build.log"; exit 2; }; }
make -s -C "$P" clean >/dev/null 2>&1
build "$P/common"
# lib: the C libraries alone. The rest of bof is PTT's services in Go, which the driver
# does not run (services.c answers for them).
build "$P/bof" lib
build "$P/mbbsd" -f "$HERE/driver.mk" HERE="$HERE" OUT="$OUT" "$OUT/driver"

iconv -f UTF-8 -t BIG5 "$HERE/seed.tsv" >"$OUT/seed.big5" || exit 2
node "$HERE/capture.mjs" "$OUT/driver" "$OUT/seed.big5" "$ROOT/tests/unit/fixtures/ptt_src_screens" || exit 2
echo "ok: $(cd "$P" && git rev-parse --short HEAD 2>/dev/null)"
