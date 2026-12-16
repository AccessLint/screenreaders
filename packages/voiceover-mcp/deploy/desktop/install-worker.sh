#!/bin/bash
set -euo pipefail
umask 077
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
  local reply
  reply=$(printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"setup","version":"1"}}}' | ./guest/voiceover-mcp stdio)
  [[ "$(printf '%s' "$reply" | /usr/bin/plutil -extract result.serverInfo.version raw -o - -)" = "$version" ]]
}

if [[ -e "$destination" || -L "$destination" ]]; then
  [[ -d "$destination" && ! -L "$destination" ]]
  verify "$destination"
  exit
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
