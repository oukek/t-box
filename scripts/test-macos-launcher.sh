#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../desktop/src-tauri"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
examples="$PWD/../../examples/macos-launcher"
(cd ../.. && pnpm --filter @t-box/api exec tsx "$PWD/desktop/src-tauri/tests/launcher/menu-fixture.mts" "$work/menu-fixture.json")
sources=(src/QuickMenu.swift src/launcher/*.swift src/windows/*.swift src/launcher/plugins/*.swift src/macTools/*/*.swift)
if [[ "${1:-}" == "--ime" ]]; then
  xcrun swiftc -j4 -parse-as-library -target "$(uname -m)-apple-macos12.0" "${sources[@]}" \
    tests/launcher/InputMethod.swift -o "$work/InputMethodTests"
  "$work/InputMethodTests" "$work"
  exit 0
fi
if [[ -n "${ARK_LAUNCHER_PYTHON:-}" ]]; then
  "$ARK_LAUNCHER_PYTHON" -I ../../scripts/macos-tools/build-python-plugin.py \
    "$examples/python-tags" --output "$work/python/plugin"
else
  echo "Python example skipped. Set ARK_LAUNCHER_PYTHON to the Python executable with PScript installed."
fi
xcrun swiftc -O -target "$(uname -m)-apple-macos12.0" "${sources[@]}" \
  tests/launcher/main.swift -o "$work/LauncherTests"
"$work/LauncherTests"
cargo build --locked
cargo test --locked plugin_worker
xcrun swiftc -parse-as-library -target "$(uname -m)-apple-macos12.0" "${sources[@]}" \
  tests/launcher/Inputs.swift tests/launcher/MenuChecks.swift tests/launcher/Clipboard.swift tests/launcher/Composition.swift tests/launcher/Plugins.swift -o "$work/PluginTests"
worker="${CARGO_TARGET_DIR:-$PWD/target}/debug/tbox-desktop"
if rustup target list --installed | grep -q '^wasm32-unknown-unknown$'; then
  bash "$examples/rust-count/build.sh" "$work/rust"
  "$work/PluginTests" "$work" "$worker" "$examples" "$work/rust/plugin"
else
  echo "Rust sample skipped. Install the target with rustup target add wasm32-unknown-unknown"
  "$work/PluginTests" "$work" "$worker" "$examples"
fi
