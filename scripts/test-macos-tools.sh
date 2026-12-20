#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
src=desktop/src-tauri/src
extra=()
if [[ " $* " == *" --bridge "* ]]; then
  extra=(-D MAC_TOOLS_BRIDGE "$src"/{QuickCenter,GlobalKeys}.swift "$src"/capture/*/*.swift)
fi
xcrun swiftc -j4 -parse-as-library -target "$(uname -m)-apple-macos12.0" \
  ${extra[@]+"${extra[@]}"} "$src"/QuickMenu.swift "$src"/windows/*.swift "$src"/launcher/*.swift "$src"/launcher/plugins/*.swift \
  "$src"/macTools/*/*.swift desktop/src-tauri/tests/macTools/*.swift -o "$work/MacToolsRegression"
runs="${ARK_MAC_TOOLS_RUNS:-1}"
[[ "$runs" =~ ^[1-9]$ ]] || { echo 'ARK_MAC_TOOLS_RUNS must be between 1 and 9' >&2; exit 2; }
for ((i=1; i<=runs; i++)); do
  mkdir -p "$work/home-$i"
  CFFIXED_USER_HOME="$work/home-$i" "$work/MacToolsRegression" "$@"
done

