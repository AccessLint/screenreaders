#!/bin/bash
set -euo pipefail
if (( $# )); then
  echo 'Usage: bash release-voiceover-observer.sh' >&2
  exit 2
fi

umask 077

: "${VOICEOVER_CERTIFICATE_BASE64:?Set VOICEOVER_CERTIFICATE_BASE64 to the Developer ID Application PKCS#12 export}"
: "${VOICEOVER_CERTIFICATE_PASSWORD:?Set VOICEOVER_CERTIFICATE_PASSWORD}"
: "${VOICEOVER_NOTARY_KEY_BASE64:?Set VOICEOVER_NOTARY_KEY_BASE64 to the App Store Connect API private key}"
: "${VOICEOVER_NOTARY_KEY_ID:?Set VOICEOVER_NOTARY_KEY_ID}"

directory=$(mktemp -d "$RUNNER_TEMP/voiceover-signing.XXXXXXXX")
keychain="$directory/observer.keychain-db"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$directory"
}
trap cleanup EXIT

printf '%s' "$VOICEOVER_CERTIFICATE_BASE64" | /usr/bin/base64 -D > "$directory/certificate.p12"
printf '%s' "$VOICEOVER_NOTARY_KEY_BASE64" | /usr/bin/base64 -D > "$directory/notary.p8"
unset VOICEOVER_CERTIFICATE_BASE64 VOICEOVER_NOTARY_KEY_BASE64

password=$(/usr/bin/openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$directory/certificate.p12" -k "$keychain" -P "$VOICEOVER_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
unset VOICEOVER_CERTIFICATE_PASSWORD
security set-key-partition-list -S apple-tool:,apple: -k "$password" "$keychain" >/dev/null

credentials=(--key "$directory/notary.p8" --key-id "$VOICEOVER_NOTARY_KEY_ID")
if [[ -n "${VOICEOVER_NOTARY_ISSUER:-}" ]]; then
  credentials+=(--issuer "$VOICEOVER_NOTARY_ISSUER")
fi
xcrun notarytool store-credentials accesslint-voiceover --keychain "$keychain" "${credentials[@]}"
umask 022
VOICEOVER_SIGNING_KEYCHAIN="$keychain" node packages/voiceover/scripts/build-observer.mts --release
