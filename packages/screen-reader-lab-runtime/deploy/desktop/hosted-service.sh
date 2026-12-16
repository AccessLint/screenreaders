#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

if [[ $# != 2 || ! $1 =~ ^(require-paused|start|status|pause)$ || $2 != /* ]]; then
  echo 'Usage: hosted-service.sh {require-paused|start|status|pause} WORKER' >&2
  exit 2
fi
action=$1
worker=$2
label=com.accesslint.voiceover.hosted
domain="gui/$(id -u)"
agents="$HOME/Library/LaunchAgents"
plist="$agents/$label.plist"
legacy="$agents/homebrew.mxcl.voiceover-mcp.plist"
workers="$HOME/Library/Application Support/AccessLint/ScreenReaderLab/workers"

fail() {
  echo "$*" >&2
  exit 1
}

loaded() {
  launchctl print "$domain/$label" >/dev/null 2>&1
}

[[ ! -e "$legacy" && ! -L "$legacy" ]] || fail 'Another worker is installed on this desktop.'
[[ ! -L "$plist" ]] || fail 'Refusing to replace a linked service definition.'
if [[ -e "$plist" ]]; then
  previous=$(plutil -extract ProgramArguments.0 raw -o - "$plist")
  [[ "$previous" = "$workers/"*/guest/voiceover-worker && "$(plutil -extract Label raw -o - "$plist")" = "$label" &&
     "$(plutil -extract ProgramArguments.1 raw -o - "$plist")" = serve ]] ||
    fail 'Unrecognized service definition.'
fi

case "$action" in
  pause)
    if loaded; then
      [[ -f "$plist" ]] || fail 'Cannot verify the loaded service definition.'
      launchctl bootout "$domain/$label"
    fi
    if [[ -f "$plist" ]]; then rm "$plist"; fi
    echo 'Hosted service paused. Run ./scripts/screen-reader-lab hosted connect to resume.'
    exit 0
    ;;
  status)
    loaded || fail 'The service is paused. Run ./scripts/screen-reader-lab hosted connect.'
    [[ ${previous:-} = "$worker" ]] || fail 'The running service uses a different worker version.'
    exit 0
    ;;
  require-paused|start)
    if [[ -e "$plist" ]] || loaded; then
      fail 'Run ./scripts/screen-reader-lab hosted pause before changing the hosted worker.'
    fi
    if [[ "$action" = require-paused ]]; then exit 0; fi
    ;;
esac

[[ "$worker" = "$workers/"*/guest/voiceover-worker && -x "$worker" ]] || fail 'Missing hosted worker.'
mkdir -p "$agents" "$HOME/Library/Logs/AccessLint"
log="$HOME/Library/Logs/AccessLint/screen-reader-lab-hosted.log"
staging=$(mktemp -d "$agents/.voiceover.XXXXXXXX")
trap 'rm -rf "$staging"' EXIT
file="$staging/$label.plist"
plutil -create xml1 "$file"
plutil -insert Label -string "$label" "$file"
plutil -insert ProgramArguments -array "$file"
plutil -insert ProgramArguments.0 -string "$worker" "$file"
plutil -insert ProgramArguments.1 -string serve "$file"
plutil -insert LimitLoadToSessionType -string Aqua "$file"
plutil -insert RunAtLoad -bool true "$file"
plutil -insert KeepAlive -dictionary "$file"
plutil -insert KeepAlive.SuccessfulExit -bool false "$file"
plutil -insert ExitTimeOut -integer 60 "$file"
plutil -insert StandardOutPath -string "$log" "$file"
plutil -insert StandardErrorPath -string "$log" "$file"
mv "$file" "$plist"
if ! launchctl bootstrap "$domain" "$plist"; then
  rm "$plist"
  fail 'Could not load the hosted service in the signed-in guest desktop.'
fi
