#!/bin/sh
# Draws extension/icons/*.png from assets/icon.svg. Only needed after changing the drawing. Usage: scripts/icons.sh <path to Chrome>
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
for size in 16 48 128; do
  # The small ones lose the margin, or they would look tiny in the toolbar.
  box='0 0 128 128'
  [ "$size" = 128 ] || box='14 14 100 100'
  svg=$(sed "s/viewBox=\"[^\"]*\"/viewBox=\"$box\"/" assets/icon.svg)
  printf '<!doctype html><style>body{margin:0;overflow:hidden}svg{display:block;width:%spx;height:%spx}</style>%s' $size $size "$svg" > "$tmp/icon.html"
  page="$tmp/icon.html" out="$PWD/extension/icons/$size.png"
  if command -v cygpath > /dev/null; then page=$(cygpath -m "$page") out=$(cygpath -m "$out"); fi
  "$1" --headless --disable-gpu --user-data-dir="$(dirname "$page")/profile" --hide-scrollbars \
    --default-background-color=00000000 --window-size=$size,$size --screenshot="$out" "file:///$page" 2> /dev/null
done
