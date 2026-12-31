#!/bin/sh
# Make ../icon.png, ../icon.ico (from icon.svg) and ../icon.icns (from
# icon-mac.svg) again, on macOS, after either SVG changes:
#
#   sh make.sh <electron-builder's icons toolset>/icon-tool.js
#
# The toolset is in electron-builder's cache once it has packaged the app:
# ~/Library/Caches/electron-builder/icons@*/*/icon-tool.js
set -eu
tool=$1
here=$(cd "$(dirname "$0")" && pwd)
out=$(dirname "$here")
tmp=$(mktemp -d)

sips -s format png "$here/icon.svg" --out "$out/icon.png" >/dev/null
# On Node: the tool hangs on bun (ADR-0044).
node "$tool" --input="$out/icon.png" --format=ico --out="$tmp"
cp "$tmp/icon.ico" "$out/icon.ico"

# No 16 and 32 pixel images: macOS 26 does not take a plate that small for
# one, and puts the icon on its grey plate at those sizes. Without them it
# scales a larger image down, plate and all.
set="$tmp/icon.iconset"
mkdir "$set"
sips -s format png "$here/icon-mac.svg" --out "$set/icon_512x512@2x.png" >/dev/null
resize() { sips -z "$1" "$1" "$set/icon_512x512@2x.png" --out "$set/$2.png" >/dev/null; }
resize 64 icon_32x32@2x
resize 128 icon_128x128
resize 256 icon_128x128@2x
resize 256 icon_256x256
resize 512 icon_256x256@2x
resize 512 icon_512x512
iconutil -c icns "$set" -o "$out/icon.icns"
