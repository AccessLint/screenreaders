#!/bin/bash
set -euo pipefail

[[ $# = 2 && -f "$2" && "$1" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || {
  echo 'Usage: install-archive.sh VM_NAME ARCHIVE' >&2
  exit 2
}
vm=$1
archive=$2
digest=$(/usr/bin/shasum -a 256 "$archive" | /usr/bin/cut -d ' ' -f 1)
upload=$(tart exec "$vm" /usr/bin/mktemp /tmp/accesslint-release.XXXXXXXX)
tart exec -i "$vm" /usr/bin/tee "$upload" < "$archive" >/dev/null
tart exec -i "$vm" /bin/bash -s -- "$upload" "$digest" <<'GUEST'
set -euo pipefail
upload=$1
digest=$2
trap 'rm -f "$upload"' EXIT
if [[ "$(/usr/bin/shasum -a 256 "$upload" | cut -d ' ' -f 1)" != "$digest" ]]; then
  echo 'The release archive checksum changed during transfer.' >&2
  exit 1
fi
brew_bin=/opt/homebrew/bin/brew
cache="$HOME/.cache/accesslint-voiceover"
mkdir -p "$cache"
archive="$cache/$digest.tgz"
mv "$upload" "$archive"
tap=$("$brew_bin" --repository accesslint/voiceover-dev)
mkdir -p "$tap/Formula"
git -C "$tap" init -q
formula="$tap/Formula/voiceover-mcp.rb"
version=$(tar -xOzf "$archive" ./packages/voiceover-mcp/package.json | /usr/bin/plutil -extract version raw -o - -)
tar -xOzf "$archive" ./deploy/voiceover-mcp.rb.in | /usr/bin/ruby -ruri -e '
  path, digest, version = ARGV
  puts STDIN.read.gsub("@ARTIFACT@", "file://" + URI::DEFAULT_PARSER.escape(path)).gsub("@SHA256@", digest).gsub("@VERSION@", version)
' "$archive" "$digest" "$version" > "$formula"
if ! "$brew_bin" list --versions accesslint/voiceover-dev/voiceover-mcp >/dev/null; then
  "$brew_bin" install accesslint/voiceover-dev/voiceover-mcp
elif [[ ! -f "$cache/installed" || "$(cat "$cache/installed")" != "$digest" ]]; then
  "$brew_bin" services stop accesslint/voiceover-dev/voiceover-mcp
  "$brew_bin" reinstall accesslint/voiceover-dev/voiceover-mcp
fi </dev/null
echo "$digest" > "$cache/installed"
GUEST
