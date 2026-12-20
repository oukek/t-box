#!/usr/bin/env bash
# Sign the extension before Tauri copies it into the host and signs the app.
set -euo pipefail
umask 077
bundle=$1
entitlements=$2
: "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}" "${APPLE_SIGNING_IDENTITY:?}" "${APPLE_TEAM_ID:?}"
if [[ ! $APPLE_TEAM_ID =~ ^[A-Z0-9]{10}$ || $APPLE_SIGNING_IDENTITY != "Developer ID Application: "*" ($APPLE_TEAM_ID)" ]]; then
  echo '访达扩展需要与 APPLE_TEAM_ID 匹配的完整 Developer ID Application 签名身份。' >&2
  exit 1
fi

# As in Tauri, keep the temporary keychain on the user search list while
# codesign resolves the identity and builds its chain. Preserve paths with spaces.
tmp=$(mktemp -d)
restore=(security list-keychains -d user -s)
keychain=
cleanup() {
  local status=$?
  if [[ -n "$keychain" ]]; then
    "${restore[@]}" || status=1
    security delete-keychain "$keychain" || status=1
  fi
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT
security list-keychains -d user > "$tmp/search-list"
while read -r entry; do
  [[ -n "$entry" ]] || continue
  entry=${entry#\"}
  restore+=("${entry%\"}")
done < "$tmp/search-list"

password=$(openssl rand -hex 24)
new_keychain="$HOME/Library/Keychains/ark-finder-$(openssl rand -hex 16).keychain-db"
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$tmp/signing.p12"
security create-keychain -p "$password" "$new_keychain"
keychain=$new_keychain
security unlock-keychain -p "$password" "$keychain"
security import "$tmp/signing.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
security set-keychain-settings -t 3600 -u "$keychain"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
"${restore[@]}" "$keychain"

# Only the imported identity may sign. A similarly named login-keychain
# certificate or a second valid certificate must never be picked by accident.
security find-identity -v -p codesigning "$keychain" > "$tmp/identities"
pattern='^[[:space:]]*[0-9]+\)[[:space:]]+([[:xdigit:]]{40})[[:space:]]+"(.*)"[[:space:]]*$'
fingerprint=
while IFS= read -r line; do
  [[ $line =~ $pattern ]] || continue
  [[ ${BASH_REMATCH[2]} == "$APPLE_SIGNING_IDENTITY" ]] || continue
  if [[ -n "$fingerprint" && "$fingerprint" != "${BASH_REMATCH[1]}" ]]; then
    echo '访达扩展找到多张同名有效证书，请在 APPLE_CERTIFICATE 中只保留一个签名身份。' >&2
    exit 1
  fi
  fingerprint=${BASH_REMATCH[1]}
done < "$tmp/identities"
if [[ -z "$fingerprint" ]]; then
  if grep -Eq '^[[:space:]]*[0-9]+\)' "$tmp/identities"; then
    echo '访达扩展导入的有效签名身份与 APPLE_SIGNING_IDENTITY 不匹配，请核对证书名称与团队。' >&2
  else
    echo '访达扩展临时钥匙串中没有有效的签名身份，请检查证书有效期、配对私钥及 Developer ID 中间证书。' >&2
  fi
  exit 1
fi
codesign --force --options runtime --timestamp --keychain "$keychain" --sign "$fingerprint" --entitlements "$entitlements" "$bundle"
signature=$(codesign -dv --verbose=4 "$bundle" 2>&1)
if ! grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" <<< "$signature" || ! grep -Fxq "Authority=$APPLE_SIGNING_IDENTITY" <<< "$signature"; then
  echo '访达扩展签名后的团队或证书名称与配置不一致，已停止打包。' >&2
  exit 1
fi
codesign --verify --strict "$bundle"
