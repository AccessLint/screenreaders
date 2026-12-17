#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

if [[ $# -lt 2 || $# -gt 3 || ! $1 =~ ^(require-paused|start|status|pause|inspect)$ || $2 != /* ]]; then
  echo 'Usage: hosted-service.sh {require-paused|start|status|pause|inspect} WORKER [BUILD]' >&2
  exit 2
fi
action=$1
worker=$2
label=com.accesslint.voiceover.hosted
domain="gui/$(id -u)"
agents="$HOME/Library/LaunchAgents"
plist="$agents/$label.plist"
legacy="$agents/homebrew.mxcl.voiceover-mcp.plist"
directory="$HOME/Library/Application Support/AccessLint/ScreenReaderLab"
workers="$directory/workers"
build=${3:-}
record="$directory/worker-build.json"
pending="$directory/worker-update.json"
enrollment="$directory/enrollment.json"
if [[ -n "$build" && ! "$build" =~ ^[1-9][0-9]{0,14}$ ]]; then exit 2; fi

fail() {
  if [[ "$action" = inspect ]]; then
    echo worker_unknown
    exit 0
  fi
  echo "$*" >&2
  exit 1
}

loaded() {
  launchctl print "$domain/$label" >/dev/null 2>&1
}

record_build() {
  local digest file saved
  [[ -n "$build" ]] || return 0
  digest=${worker#"$workers/"}
  digest=${digest%/guest/voiceover-worker}
  [[ "$digest" =~ ^[0-9a-f]{64}$ && ! -L "$record" ]] || return 1
  if [[ -f "$record" ]]; then
    saved=$(plutil -extract build raw -expect integer -o - "$record")
    [[ "$saved" =~ ^[1-9][0-9]{0,14}$ ]] || fail 'Invalid worker build.'
    if [[ "$saved" -ge "$build" ]]; then
      [[ "$(plutil -extract digest raw -o - "$record")" = "$digest" ]] || fail 'Newer worker recorded.'
      return 0
    fi
  fi
  file=$(mktemp "$directory/.worker-build.XXXXXXXX")
  printf '{"build":%s,"digest":"%s"}\n' "$build" "$digest" > "$file"
  mv "$file" "$record"
}

inspect() {
  local job program
  [[ ! -L "$pending" && ! -L "$enrollment" && ! -L "$record" ]] || fail 'Invalid service state.'
  if [[ -f "$pending" ]]; then
    echo recover
  elif job=$(launchctl print "$domain/$label" 2>/dev/null); then
    program=$(awk '/^[[:space:]]*program = / {sub(/^[[:space:]]*program = /, ""); print; exit}' <<< "$job")
    [[ -n "$program" && "$program" = "${previous:-}" && -x "$program" ]] || fail 'Unrecognized loaded service.'
    if [[ "$program" != "$worker" ]]; then
      echo upgrade
    elif grep -Eq '^[[:space:]]*state = running$' <<< "$job" && grep -Eq '^[[:space:]]*pid = [1-9][0-9]*$' <<< "$job"; then
      record_build
      echo current
    else
      echo recover
    fi
  elif [[ -e "$plist" ]]; then
    fail 'The configured service is not loaded.'
  elif [[ -f "$enrollment" && "$(plutil -extract registered raw -o - "$enrollment" 2>/dev/null)" = true ]]; then
    echo paused
  else
    echo unpaired
  fi
}

[[ ! -e "$legacy" && ! -L "$legacy" ]] || fail 'Another worker is installed on this desktop.'
[[ ! -L "$plist" ]] || fail 'Refusing to replace a linked service definition.'
if [[ -e "$plist" ]]; then
  if plutil -extract Program raw -o - "$plist" >/dev/null 2>&1 ||
    plutil -extract ProgramArguments.2 raw -o - "$plist" >/dev/null 2>&1; then
    fail 'Unrecognized launch arguments.'
  fi
  previous=$(plutil -extract ProgramArguments.0 raw -o - "$plist")
  [[ "$previous" = "$workers/"*/guest/voiceover-worker && "$(plutil -extract Label raw -o - "$plist")" = "$label" &&
     "$(plutil -extract ProgramArguments.1 raw -o - "$plist")" = serve ]] ||
    fail 'Unrecognized service definition.'
fi

case "$action" in
  inspect)
    inspect
    exit 0
    ;;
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
record_build
