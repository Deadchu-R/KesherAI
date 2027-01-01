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
montage -label %t -pointsize 14 -tile 4x -geometry 330x733+4+4 "${files[@]}" "out/sheet$n.png" 2> out/montage.log \
        || { echo "::error::$(tail -3 out/montage.log | tr '\n' ' ')"; exit 1; }
for q in 60 45 30 20 12 6 2; do
    cwebp -quiet -q $q "out/sheet$n.png" -o "out/sheet$n.webp"
    [ "$(stat -c %s "out/sheet$n.webp")" -le 29500 ] && break
done
python3 -I "$here/report.py" "$IMAGE-sheet$n" "out/sheet$n.webp" base64
