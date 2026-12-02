#!/bin/sh
# データ取得用ファームの PC 用単体テスト（T14）
#   使い方：このフォルダで  sh run.sh
#   必要なもの：C++ コンパイラ（g++ または clang++）、awk
# ファームのソースから「// @@HOST_TEST_BEGIN」〜「// @@HOST_TEST_END」の区間だけを取り出してテストする。
set -eu

cd "$(dirname "$0")"
SRC=../vibration_logger/vibration_logger.ino
OUT=build
mkdir -p "$OUT"

# 行頭が「// @@HOST_TEST_BEGIN」の行から「// @@HOST_TEST_END」の行までを取り出す
awk '
  /^\/\/ @@HOST_TEST_BEGIN/ { on = 1; next }
  /^\/\/ @@HOST_TEST_END/   { on = 0; next }
  on { print }
' "$SRC" > "$OUT/host_test_extract.h"

if [ ! -s "$OUT/host_test_extract.h" ]; then
  echo "HOST_TEST の区間が見つかりません: $SRC" >&2
  exit 1
fi

CXX=${CXX:-c++}
"$CXX" -std=c++17 -Wall -Wextra -I"$OUT" -o "$OUT/test_conditions" test_conditions.cpp
"$OUT/test_conditions"
