#!/bin/bash
set -euo pipefail

mode=hosted
max_args=2
if [[ ${1:-} = --local ]]; then
  mode=local
  max_args=1
  shift
elif [[ ${1:-} = --renew ]]; then
  mode=renew
  shift
fi
vm=${1:-accesslint-voiceover}
if (( $# > max_args )) || [[ ! "$vm" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]]; then
  echo 'Usage: voiceover-vm [--renew] [VM_NAME [RAILS_HTTPS_ORIGIN]] | --local [VM_NAME]' >&2
  exit 2
fi
image=ghcr.io/cirruslabs/macos-golden-gate-base:latest
if ! tart get "$vm" >/dev/null 2>&1; then
  tart clone "$image" "$vm"
fi

state=$(tart get "$vm" --format json | /usr/bin/plutil -extract State raw -o - -)
if [[ "$state" = stopped ]]; then
  logs="$HOME/Library/Logs/AccessLint"
  mkdir -p "$logs"
  nohup tart run "$vm" >>"$logs/$vm.log" 2>&1 </dev/null &
fi

deadline=$((SECONDS + 180))
until tart exec "$vm" /usr/bin/true >/dev/null 2>&1; do
  if (( SECONDS >= deadline )); then
    echo "The Tart guest agent on $vm did not become available. Check the guest login or use a new base VM." >&2
    exit 1
  fi
  sleep 2
done
tart exec "$vm" /usr/bin/defaults write com.apple.loginwindow TALLogoutSavesState -bool false
brew_bin=/opt/homebrew/bin/brew
formula=accesslint/tap/voiceover-mcp
if [[ -n "${VOICEOVER_MCP_ARCHIVE:-}" ]]; then
  formula=accesslint/voiceover-dev/voiceover-mcp
  digest=$(/usr/bin/shasum -a 256 "$VOICEOVER_MCP_ARCHIVE" | /usr/bin/cut -d ' ' -f 1)
  upload=$(tart exec "$vm" /usr/bin/mktemp /tmp/accesslint-release.XXXXXXXX)
  tart exec -i "$vm" /bin/sh -c 'cat > "$1"' sh "$upload" < "$VOICEOVER_MCP_ARCHIVE"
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
else
  tart exec "$vm" "$brew_bin" install "$formula"
fi
tart exec "$vm" /usr/bin/sudo -n /usr/bin/safaridriver --enable
if [[ "$mode" = local ]]; then
  echo 'Local worker installed. Enable VoiceOver and AppleScript control in the guest, then authorize the observer:'
  echo "tart exec $vm /opt/homebrew/bin/voiceover-mcp authorize"
  exit 0
fi
args=(enroll)
if (( $# == 2 )); then args+=(--rails-url "$2"); fi
service_action=start
if [[ "$mode" = renew ]]; then
  args+=(--renew)
  service_action=restart
fi
if [[ -t 1 ]]; then
  approval=$(tart exec "$vm" /opt/homebrew/bin/voiceover-mcp "${args[@]}" --approval-url)
  args=(enroll)
  if [[ "$approval" = https://* ]]; then
    /usr/bin/open "$approval" || echo "Open $approval to approve this Mac."
  fi
fi
tart exec "$vm" /opt/homebrew/bin/voiceover-mcp "${args[@]}"
echo 'In the VM, start VoiceOver and enable AppleScript control in VoiceOver Utility. Approve any Accessibility and Automation prompts from the worker.'
tart exec "$vm" "$brew_bin" services "$service_action" "$formula" --file=/opt/homebrew/etc/voiceover-mcp/homebrew.mxcl.voiceover-mcp.plist
tart exec "$vm" /opt/homebrew/bin/voiceover-mcp wait
