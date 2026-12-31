#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
app="$work/Hack Code.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$work/HackCode.iconset" "$root/downloads"
cp "$root/native/macos/Info.plist" "$app/Contents/Info.plist"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$root/native/icons/hack-code.png" --out "$work/HackCode.iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$root/native/icons/hack-code.png" --out "$work/HackCode.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work/HackCode.iconset" -o "$app/Contents/Resources/HackCode.icns"
swiftc -target arm64-apple-macos12 -framework Cocoa -framework WebKit "$root/native/macos/HackCode.swift" -o "$work/arm64"
swiftc -target x86_64-apple-macos12 -framework Cocoa -framework WebKit "$root/native/macos/HackCode.swift" -o "$work/x86_64"
lipo -create "$work/arm64" "$work/x86_64" -output "$app/Contents/MacOS/HackCode"
hdiutil create -volname "Hack Code" -srcfolder "$app" -ov -format UDZO "$root/downloads/HackCode-macOS.dmg"
