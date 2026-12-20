#!/usr/bin/env bash
set -euo pipefail
arch="$1"
archive="$2"
dmg="$3"
cpu="$arch"
if [[ "$arch" == aarch64 ]]; then cpu=arm64; fi
work="$(mktemp -d)"
mount="$work/image"
mkdir -p "$mount" "$work/update"
cleanup() {
  hdiutil detach "$mount" -quiet 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
tar -xzf "$archive" -C "$work/update"
# Staple a ticket to the final disk image as well as the app inside it.
xcrun notarytool submit "$dmg" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$mount"
test "$(readlink "$mount/Applications")" = /Applications
for app in "$mount/T方舟.app" "$work/update/T方舟.app"; do
  test "$(lipo -archs "$app/Contents/MacOS/tbox-desktop")" = "$cpu"
  test -s "$app/Contents/Resources/applications/index.json"
  test -s "$app/Contents/Resources/FinderNotices.txt"
  codesign --verify --deep --strict "$app"
  /usr/libexec/PlistBuddy -c 'Print :NSMicrophoneUsageDescription' "$app/Contents/Info.plist" | grep -q .
  /usr/libexec/PlistBuddy -c 'Print :NSPhotoLibraryUsageDescription' "$app/Contents/Info.plist" | grep -q .
  codesign -d --entitlements - --xml "$app" 2>/dev/null >"$work/signed.plist"
  /usr/libexec/PlistBuddy -c 'Print :com.apple.security.device.audio-input' "$work/signed.plist" | grep -qx true
  identity="$(codesign -dv --verbose=4 "$app" 2>&1)"
  grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" <<< "$identity"
  grep -q '^Authority=Developer ID Application:' <<< "$identity"
  finder="$app/Contents/PlugIns/ArkFinder.appex"
  test "$(lipo -archs "$finder/Contents/MacOS/ArkFinder")" = "$cpu"
  codesign --verify --strict "$finder"
  codesign -dv --verbose=4 "$finder" 2>&1 | grep -Fx "TeamIdentifier=$APPLE_TEAM_ID"
  codesign -d --entitlements - --xml "$finder" 2>/dev/null >"$work/finder.plist"
  /usr/libexec/PlistBuddy -c 'Print :com.apple.security.app-sandbox' "$work/finder.plist" | grep -qx true
  for plist in "$work/signed.plist" "$work/finder.plist"; do
    test "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.application-groups:0' "$plist")" = "$APPLE_TEAM_ID.cn.tboxos.desktop.finder"
  done
  test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$finder/Contents/Info.plist")" = cn.tboxos.desktop.finder
  test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$finder/Contents/Info.plist")" = "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")"
  xcrun stapler validate "$app"
  spctl --assess --type execute "$app"
done
cmp "$mount/T方舟.app/Contents/_CodeSignature/CodeResources" "$work/update/T方舟.app/Contents/_CodeSignature/CodeResources"
cmp "$mount/T方舟.app/Contents/MacOS/tbox-desktop" "$work/update/T方舟.app/Contents/MacOS/tbox-desktop"
