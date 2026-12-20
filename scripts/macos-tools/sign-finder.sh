#!/usr/bin/env bash
# Tauri signs the container after copying PlugIns. Sign the embedded target
# first, with its own sandbox entitlements and the same release identity.
set -euo pipefail
umask 077
bundle=$1
entitlements=$2
: "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}" "${APPLE_SIGNING_IDENTITY:?}" "${APPLE_TEAM_ID:?}"
tmp=$(mktemp -d)
keychain="$tmp/finder.keychain-db"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
password=$(openssl rand -hex 24)
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$tmp/signing.p12"
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$tmp/signing.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
codesign --force --options runtime --timestamp --keychain "$keychain" --sign "$APPLE_SIGNING_IDENTITY" --entitlements "$entitlements" "$bundle"
codesign -dv --verbose=4 "$bundle" 2>&1 | grep -Fx "TeamIdentifier=$APPLE_TEAM_ID"
codesign --verify --strict "$bundle"
