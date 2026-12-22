#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
out="${ARK_ISLAND_OUTPUT:-$work/images}"
mkdir -p "$out" "$work/home"
out="$(cd "$out" && pwd)"
pnpm --filter @t-box/api exec tsx "$PWD/desktop/src-tauri/tests/island/fixture.mts" "$work/fixture.json"
(cd app && node --input-type=module - "$work" <<'JS'
import { build } from 'vite'
await build({
  configFile: false, logLevel: 'error',
  build: {
    write: true, outDir: process.argv[2], emptyOutDir: false, copyPublicDir: false,
    lib: { entry: '../desktop/src-tauri/tests/island/bridge.mts', formats: ['iife'], name: 'IslandRegression', fileName: () => 'bridge.js' },
  },
})
JS
)
cd desktop/src-tauri
sources=(src/{QuickMenu,GlobalKeys,QuickCenter}.swift src/windows/*.swift src/launcher/*.swift src/launcher/plugins/*.swift src/{macTools,capture,island}/*/*.swift)
opt=-Onone
if [[ " $* " == *" --performance "* ]]; then opt=-O; fi
xcrun swiftc "$opt" -j4 -parse-as-library -target "$(uname -m)-apple-macos12.0" "${sources[@]}" tests/island/*.swift -o "$work/IslandTests"
CFFIXED_USER_HOME="$work/home" "$work/IslandTests" "$work" "$out" "$@" | tee "$work/test.log"
grep -Fxq 'Island regression completed' "$work/test.log"
