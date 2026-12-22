#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../desktop/src-tauri"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
xcrun swiftc -j4 -parse-as-library -target "$(uname -m)-apple-macos12.0" \
  src/windows/PanelDragArea.swift src/launcher/LauncherStyle.swift src/macTools/Permissions/*.swift \
  src/launcher/CaptureShortcuts.swift src/launcher/CapturePasteboard.swift src/launcher/ClipboardStore.swift \
  src/capture/*/*.swift tests/capture/*.swift -o "$work/CaptureTests"
for arg in "$@"; do
  if [[ "$arg" == "--probe" ]]; then
    "$work/CaptureTests" "$@"
    exit 0
  fi
done
"$work/CaptureTests" --movies "$work/movies" --matrix "$@" | tee "$work/checks.log"
grep -Fxq "Capture regression completed" "$work/checks.log"
if command -v ffprobe >/dev/null && command -v ffmpeg >/dev/null; then
  python3 tests/capture/check-movies.py "$work/movies"
else
  echo 'SKIP decoded-frame and audio-spectrum checks. Install ffmpeg and ffprobe to enable them.'
fi
