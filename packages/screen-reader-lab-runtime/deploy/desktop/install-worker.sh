#!/bin/bash
set -euo pipefail
umask 077
if [[ ( $# != 3 && $# != 5 ) || $1 != /* || ! $2 =~ ^[0-9a-f]{64}$ || -z $3 ||
      ( $# = 5 && ( $4 != /* || ! $5 =~ ^[0-9a-f]{64}$ ) ) ]]; then
  echo 'Usage: install-worker.sh DESTINATION PAYLOAD_SHA256 VERSION [ARCHIVE ARCHIVE_SHA256]' >&2
  exit 2
fi
destination=$1
digest=$2
version=$3
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

verify() {
  cd "$1"
  printf '%s  payload.sha256\n' "$digest" | /usr/bin/shasum -a 256 -c - >/dev/null
  /usr/bin/shasum -a 256 -c payload.sha256 >/dev/null
  /usr/bin/codesign --verify --strict runtime/bun
  /usr/bin/codesign --verify --strict --deep "guest/native/darwin-arm64/AccessLint VoiceOver Observer.app"
  if /usr/bin/grep -q '  guest/bin/cloudflared$' payload.sha256; then
    /usr/bin/codesign --verify --strict guest/bin/cloudflared
    [[ -x guest/bin/cloudflared && "$(./guest/voiceover-worker version)" = "$version" ]]
    return
  fi
  local reply
  reply=$(printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"setup","version":"1"}}}' | ./guest/voiceover-worker stdio)
  [[ "$(printf '%s' "$reply" | /usr/bin/plutil -extract result.serverInfo.version raw -o - -)" = "$version" ]]
}

if [[ $# = 3 ]]; then
  if [[ ! -d "$destination" || -L "$destination" ]]; then
    echo 'The installed worker is missing or invalid. Run Screen Reader Lab setup again.' >&2
    exit 1
  fi
  verify "$destination"
  exit
fi

if [[ -e "$destination" || -L "$destination" ]]; then
  echo 'The worker destination already exists. Run Screen Reader Lab setup again.' >&2
  exit 1
fi
upload=$4
printf '%s  %s\n' "$5" "$upload" | /usr/bin/shasum -a 256 -c - >/dev/null || {
  echo "The worker transfer failed verification. Retry Screen Reader Lab setup." >&2
  exit 1
}
parent=$(dirname "$destination")
mkdir -p "$parent"
staging=$(mktemp -d "$parent/.install.XXXXXXXX")
trap 'rm -rf "$staging"' EXIT
/usr/bin/tar -xzf "$upload" -C "$staging"
verify "$staging"
mv "$staging" "$destination"
