#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
src=desktop/src-tauri/src
if [[ " $* " == *" --finder "* && -z "${ARK_FINDER_WORKER:-}" ]]; then
  (cd desktop/src-tauri && cargo build --locked)
  export ARK_FINDER_WORKER="$(cd desktop/src-tauri && cd "${CARGO_TARGET_DIR:-target}" && pwd)/debug/tbox-desktop"
fi
if [[ -n "${ARK_FINDER_WORKER:-}" && ! -x "$ARK_FINDER_WORKER" ]]; then
  echo 'ARK_FINDER_WORKER must point to the native macOS executable' >&2
  exit 2
fi
extra=()
if [[ " $* " == *" --bridge "* ]]; then
  extra=(-D MAC_TOOLS_BRIDGE "$src"/{QuickCenter,GlobalKeys}.swift "$src"/capture/*/*.swift "$src"/island/*/*.swift)
fi
xcrun swiftc -j4 -parse-as-library -target "$(uname -m)-apple-macos12.0" \
  ${extra[@]+"${extra[@]}"} "$src"/QuickMenu.swift "$src"/windows/*.swift "$src"/launcher/*.swift "$src"/launcher/plugins/*.swift \
  "$src"/macTools/*/*.swift desktop/src-tauri/finder/FinderMenu.swift desktop/src-tauri/tests/macTools/*.swift -o "$work/MacToolsRegression"
runs="${ARK_MAC_TOOLS_RUNS:-1}"
[[ "$runs" =~ ^[1-9]$ ]] || { echo 'ARK_MAC_TOOLS_RUNS must be between 1 and 9' >&2; exit 2; }
for ((i=1; i<=runs; i++)); do
  mkdir -p "$work/home-$i"
  CFFIXED_USER_HOME="$work/home-$i" "$work/MacToolsRegression" "$@" | tee "$work/checks-$i.log"
  grep -Fxq "Mac tools regression completed" "$work/checks-$i.log"
done

