set -eu
out=$1
cd "$(dirname "$0")"
for platform in mac ios; do
  app=$out/$platform.app
  dst=$app
  if [ "$platform" = mac ];then
    dst=$app/Contents
    mkdir -p "$dst/MacOS" "$dst/Resources"
    cp "$out"/*.html "$dst/Resources/"
    swiftc -target arm64-apple-macos12.0 main.swift ../../native/apple/RuntimeWebViews.swift -o "$dst/MacOS/Lab"
  else
    mkdir -p "$dst"
    cp "$out"/*.html "$dst/"
    xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios16.0-simulator main.swift ../../native/apple/RuntimeWebViews.swift -o "$dst/Lab"
  fi
  cat >"$dst/Info.plist" <<PLIST
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>cn.tboxos.runtimelab</string>
<key>CFBundleExecutable</key><string>Lab</string>
<key>CFBundleName</key><string>RuntimeLab</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
<key>UILaunchScreen</key><dict/>
</dict></plist>
PLIST
  codesign --force -s - "$app"
done
