#!/bin/bash
# Joins screenshots into one small picture and prints it as notices: sheet.sh <number> <name>...
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
n=$1
shift
files=()
for name in "$@"; do [ -f "out/shots/$name.png" ] && files+=("out/shots/$name.png"); done
[ ${#files[@]} -gt 0 ] || { echo "none of: $*"; exit 0; }
# The quality drops until the picture fits in ten notices (10 x 4000 base64 characters).
for q in 55 45 35 25 15 8; do
    montage -label %t -pointsize 14 -tile 4x -geometry 360x800+4+4 "${files[@]}" -quality $q "out/sheet$n.webp" 2> out/montage.log \
        || { echo "::error::$(tail -3 out/montage.log | tr '\n' ' ')"; exit 1; }
    [ "$(stat -c %s "out/sheet$n.webp")" -le 29500 ] && break
done
python3 -I "$here/report.py" "$IMAGE-sheet$n" "out/sheet$n.webp" base64
