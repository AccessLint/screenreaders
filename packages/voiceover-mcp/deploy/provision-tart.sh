#!/bin/bash
set -euo pipefail

umask 077
export PATH="$PATH:/opt/homebrew/bin"
export TART_NO_AUTO_PRUNE=1
base=ghcr.io/cirruslabs/macos-golden-gate-base@sha256:75b5f048b350c584f2cdfde31671debc952463cfeb3258211a773539369afae1
template=accesslint-voiceover-template
local_vm=accesslint-voiceover-local
config="$HOME/Library/Application Support/AccessLint/VoiceOverVM"
worker=/opt/homebrew/bin/voiceover-mcp
brew_bin=/opt/homebrew/bin/brew
formula=accesslint/tap/voiceover-mcp

usage() {
  cat <<'USAGE'
Usage: voiceover-vm [--renew] [VM_NAME [RAILS_HTTPS_ORIGIN]]
       voiceover-vm --from-template NEW_VM_NAME [RAILS_HTTPS_ORIGIN]
       voiceover-vm --local [VM_NAME]
       voiceover-vm setup [--template]
       voiceover-vm update | start | stop | reset | doctor | mcp
       voiceover-vm forward PORT
USAGE
}

fail() {
  echo "$*" >&2
  exit 1
}

lock_lifecycle() {
  mkdir -p "$config"
  /usr/bin/shlock -p "$$" -f "$config/lifecycle.lock" || fail 'Another VoiceOver VM command is in progress. Retry when it finishes.'
  trap 'rm -f "$config/lifecycle.lock"' EXIT
}

unlock_lifecycle() {
  trap - EXIT
  rm -f "$config/lifecycle.lock"
}

vm_field() {
  tart get "$1" --format json | /usr/bin/plutil -extract "$2" raw -o - -
}

exists() {
  tart get "$1" >/dev/null 2>&1
}

start_guest() {
  local name=$1 logs deadline
  case "$(vm_field "$name" State)" in
    stopped)
      logs="$HOME/Library/Logs/AccessLint"
      mkdir -p "$logs"
      if [[ "$name" = "$local_vm" ]]; then set -m; fi
      nohup tart run "$name" >>"$logs/$name.log" 2>&1 </dev/null &
      if [[ "$name" = "$local_vm" ]]; then set +m; fi
      ;;
    running) ;;
    *) fail "Cannot start $name in its current state." ;;
  esac
  deadline=$((SECONDS + 180))
  until tart exec "$name" /usr/bin/true >/dev/null 2>&1; do
    if (( SECONDS >= deadline )); then
      fail "The guest agent on $name did not become available. Check the guest login and $HOME/Library/Logs/AccessLint/$name.log."
    fi
    sleep 2
  done
}

stop_guest() {
  local name=$1
  if ! tart exec -i "$name" /bin/bash -s <<'GUEST'
set -eu
preferences="$HOME/Library/Preferences/com.apple.loginwindow.plist"
restoration_disabled() {
  [[ "$(/usr/bin/plutil -extract TALBlockSavingAndLaunch raw -expect bool -o - "$preferences" 2>/dev/null)" = true ]]
}
if ! restoration_disabled; then
  /usr/bin/defaults write com.apple.loginwindow TALBlockSavingAndLaunch -bool true
  for _ in {1..50}; do
    restoration_disabled && break
    sleep 0.1
  done
  restoration_disabled
  /bin/sync
fi
GUEST
  then
    fail "Could not disable app restoration in $name. The VM is still running."
  fi
  require_idle "$name"
  tart stop "$name"
}

require_safari_ready() {
  if ! tart exec -i "$1" /bin/bash -s <<'GUEST'
set -eo pipefail
/bin/ps -ww -U "$(/usr/bin/id -u)" -o ucomm=,args= |
  /usr/bin/awk '$1 == "Safari" && !/ --automation( |$)/ { exit 1 }'
GUEST
  then
    fail "Could not confirm Safari is ready for automation. Quit Safari in $1 and reconnect Screen Reader Lab."
  fi
}

install_guest() {
  local name=$1
  tart exec "$name" /usr/bin/defaults write com.apple.loginwindow TALLogoutSavesState -bool false
  if [[ -n "${VOICEOVER_MCP_ARCHIVE:-}" ]]; then
    formula=accesslint/voiceover-dev/voiceover-mcp
    /bin/bash "$(dirname "$0")/install-archive.sh" "$name"
  else
    tart exec "$name" "$brew_bin" install "$formula"
  fi
}

require_local() {
  if ! tart exec -i "$1" /bin/sh -s <<'GUEST'
root="$HOME/Library/Application Support/AccessLint/VoiceOverMCP"
agent="$HOME/Library/LaunchAgents/homebrew.mxcl.voiceover-mcp.plist"
test ! -e "$root/enrollment.json" && test ! -L "$root/enrollment.json" &&
  test ! -e "$agent" && test ! -L "$agent"
GUEST
  then
    fail "Could not confirm $1 is free of hosted enrollment and services. Use a dedicated local VM."
  fi
}

require_idle() {
  if ! tart exec -i "$1" /bin/sh -s <<'GUEST'
lease="$HOME/Library/Application Support/AccessLint/VoiceOverMCP/desktop/desktop.lease"
journal="$HOME/Library/Caches/com.accesslint.voiceover/desktop.lock"
test ! -e "$lease" && test ! -L "$lease" && test ! -e "$journal" && test ! -L "$journal"
GUEST
  then
    fail "Close the session and wait for verified cleanup on $1 before continuing."
  fi
}

remember_vm() {
  local mac
  mac=$(vm_field "$1" MACAddress)
  [[ -n "$mac" ]] || fail "Tart did not report an identity for $1."
  printf '%s\n' "$mac" > "$config/$1.mac"
}

require_managed() {
  local mac
  [[ -s "$config/$1.mac" ]] || fail "Refusing to use an unrelated VM named $1."
  mac=$(vm_field "$1" MACAddress)
  [[ "$mac" = "$(<"$config/$1.mac")" ]] || fail "The identity of $1 changed. Check the VM before continuing."
}

require_template() {
  if [[ ! -s "$config/ready" ]] || ! exists "$template"; then
    fail 'Run voiceover-vm setup for a first installation or voiceover-vm setup --template to prepare a template alongside an existing VM.'
  fi
  require_managed "$template"
  [[ "$(vm_field "$template" State)" = stopped ]] || fail 'The template must be stopped. Run voiceover-vm setup --template to finish.'
}

start_voiceover() {
  local deadline
  if ! tart exec "$template" /usr/bin/pgrep -x VoiceOver >/dev/null; then
    tart exec "$template" /usr/bin/defaults write com.apple.VoiceOverTraining doNotShowSplashScreen -bool true
    tart exec "$template" /usr/bin/open -b com.apple.VoiceOver
  fi
  deadline=$((SECONDS + 30))
  until tart exec "$template" /usr/bin/lsappinfo find bundleID=com.apple.VoiceOver | grep -q '^ASN:'; do
    if (( SECONDS >= deadline )); then
      fail "VoiceOver did not start in $template. Check the guest desktop and rerun voiceover-vm setup."
    fi
    sleep 1
  done
}

observer_status() {
  tart exec -i "$1" /bin/bash -s <<'GUEST'
set -euo pipefail
umask 077
app='/opt/homebrew/opt/voiceover-mcp/libexec/packages/voiceover/native/darwin-arm64/AccessLint VoiceOver Observer.app'
directory=$(mktemp -d)
trap 'rm -f "$directory/permissions" "$directory/recording" "$directory/scripting"; rmdir "$directory"' EXIT

check() {
  local step=$1 reply="$directory/$1" code
  shift
  /usr/bin/open -n -g -a "$app" --stdout "$reply" --args --reply "$@"
  for _ in {1..80}; do
    if [[ -s "$reply" ]] && code=$(/usr/bin/plutil -extract code raw -expect integer -o - "$reply" 2>/dev/null); then
      if [[ "$code" != 0 ]]; then
        echo "$step"
        exit 0
      fi
      return
    fi
    sleep 0.1
  done
  echo "No valid observer reply during the $step check." >&2
  exit 1
}

check permissions preflight
check recording preflight-preview
check scripting
if ! /usr/bin/plutil -extract output raw -expect string -o - "$directory/scripting" 2>/dev/null |
  /usr/bin/plutil -extract voiceOverCursor raw -expect string -o /dev/null - >/dev/null 2>&1; then
  echo 'The VoiceOver observer returned an invalid sample.' >&2
  exit 1
fi
echo ready
GUEST
}

verify_template() {
  local status deadline=$((SECONDS + 300)) requested=false recording_requested=false opened=false
  while true; do
    status=$(observer_status "$template") || fail "Could not check the signed observer in $template. Check the guest and rerun voiceover-vm setup."
    case "$status" in
      ready) return ;;
      permissions)
        if [[ "$requested" = false ]]; then
          echo "In $template, allow AccessLint VoiceOver Observer to control VoiceOver and grant it Accessibility (Device Control and Data Access on macOS 27.2)." >&2
          [[ -t 0 ]] || break
          echo "If System Settings asks, use the VM password (default 'admin'). Never enter your Mac's password in the VM." >&2
          requested=true
          tart exec "$template" "$worker" authorize || echo 'Waiting for approval in System Settings → Privacy & Security…' >&2
          continue
        fi
        ;;
      recording)
        if [[ "$recording_requested" = false ]]; then
          echo "In $template, grant AccessLint VoiceOver Observer Screen Recording in System Settings → Privacy & Security → Screen & System Audio Recording." >&2
          [[ -t 0 ]] || break
          recording_requested=true
          tart exec "$template" "$worker" authorize-preview || echo 'Waiting for Screen Recording approval in the guest…' >&2
          continue
        fi
        ;;
      scripting)
        if [[ "$opened" = false ]]; then
          echo "In $template, enable 'Allow VoiceOver to be controlled with AppleScript' in VoiceOver Utility → General." >&2
          [[ -t 0 ]] || break
          opened=true
          tart exec "$template" /usr/bin/open -b com.apple.VoiceOverUtility
        fi
        ;;
      *) fail "Could not verify the observer in $template." ;;
    esac
    if (( SECONDS >= deadline )); then break; fi
    sleep 2
  done
  fail 'Run voiceover-vm setup again in an interactive terminal to finish approval in the guest.'
}

prepare_template() {
  [[ -z "${VOICEOVER_MCP_ARCHIVE:-}" ]] || fail 'The template uses the signed Homebrew worker. Use --local for a development archive.'
  if exists "$template"; then
    require_managed "$template"
    if [[ "$1" = setup && -s "$config/ready" && -f "$config/preview-ready" && "$(vm_field "$template" State)" = stopped ]]; then
      echo 'The local VoiceOver template is ready.'
      return
    fi
  else
    [[ "$1" = setup ]] || fail 'Template updates require a template. Use voiceover-vm setup --template to create one.'
    rm -f "$config/ready"
    tart clone "$base" "$template"
    printf '%s\n' "$base" > "$config/base"
    remember_vm "$template"
  fi
  rm -f "$config/ready" "$config/preview-ready"
  if [[ -t 0 ]]; then
    echo "In $template, the default username and password are both 'admin'." >&2
  fi
  start_guest "$template"
  require_local "$template"
  require_idle "$template"
  if [[ "$1" = update ]]; then
    tart exec "$template" "$brew_bin" update
    tart exec "$template" "$brew_bin" upgrade "$formula"
  elif ! tart exec "$template" /bin/sh -c 'test -x /opt/homebrew/bin/voiceover-mcp'; then
    install_guest "$template"
  fi
  tart exec "$template" "$worker" --help | grep -q 'authorize-preview' ||
    fail 'The template needs a worker with Screen Recording support. Run voiceover-vm update.'
  tart exec "$template" /usr/bin/sudo -n /usr/bin/safaridriver --enable
  start_voiceover
  verify_template
  require_local "$template"
  require_idle "$template"
  tart exec "$template" "$brew_bin" list --versions "$formula" > "$config/pending"
  [[ -s "$config/pending" ]] || fail 'The signed Homebrew worker is missing.'
  stop_guest "$template"
  [[ "$(vm_field "$template" State)" = stopped ]] || fail 'The template did not stop.'
  touch "$config/preview-ready"
  mv -f "$config/pending" "$config/ready"
  echo 'The local VoiceOver template is ready. Run voiceover-vm doctor to check the working clone.'
  if exists "$local_vm"; then
    echo 'Use voiceover-vm reset to apply the template to your existing local VM.'
  fi
}

start_local() {
  if exists "$local_vm"; then
    require_managed "$local_vm"
  else
    require_template
    tart clone "$template" "$local_vm"
    remember_vm "$local_vm"
  fi
  start_guest "$local_vm"
  require_local "$local_vm"
}

stop_local() {
  if ! exists "$local_vm"; then return; fi
  require_managed "$local_vm"
  if [[ "$(vm_field "$local_vm" State)" = running ]]; then
    require_local "$local_vm"
    require_idle "$local_vm"
    stop_guest "$local_vm"
  fi
  [[ "$(vm_field "$local_vm" State)" = stopped ]] || fail "Could not stop $local_vm."
}

reset_local() {
  require_template
  if exists "$local_vm"; then
    stop_local
    local backup
    backup="$local_vm-backup-$(date +%Y%m%d-%H%M%S)"
    tart rename "$local_vm" "$backup"
    echo "Saved the old VM as $backup."
  fi
  start_local
}

forward_port() {
  local port=$1 address mac
  start_local
  address=$(tart ip "$local_vm" --resolver=agent --wait=30) || fail "Could not get the IP address of $local_vm."
  [[ "$address" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || fail "Tart did not return an IPv4 address for $local_vm."
  mac=$(<"$config/$local_vm.mac")
  unlock_lifecycle
  echo "Once SSH connects, open http://127.0.0.1:$port/ in $local_vm. Press Ctrl-C to stop forwarding." >&2
  exec ssh -NT -F none -o ExitOnForwardFailure=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 \
    -o "HostKeyAlias=$local_vm-${mac//:/}" -R "127.0.0.1:$port:localhost:$port" "admin@$address"
}

is_local_command() {
  case "$1" in
    setup|update|start|stop|reset|doctor|mcp|forward) return 0 ;;
    *) return 1 ;;
  esac
}

check_local() {
  start_local </dev/null >&2
  require_safari_ready "$local_vm"
  if ! printf '' | tart exec -i "$local_vm" "$worker" stdio; then
    fail "The worker could not start stdio. Check the worker in $local_vm and upgrade it in place if needed."
  fi
  tart exec "$local_vm" "$worker" authorize
  tart exec "$local_vm" "$worker" authorize-preview
}

local_command() {
  if [[ "$1" = setup ]]; then
    [[ $# = 1 || ( $# = 2 && ${2:-} = --template ) ]] || fail 'Usage: voiceover-vm setup [--template]'
  elif [[ "$1" = forward ]]; then
    [[ $# = 2 && ${2:-} =~ ^[1-9][0-9]{0,4}$ && $2 -le 65535 ]] || fail 'Usage: voiceover-vm forward PORT (1-65535)'
  else
    [[ $# = 1 ]] || fail "Usage: voiceover-vm $1"
  fi
  lock_lifecycle
  if exists "$1"; then
    fail "A VM named $1 already exists. Rename it with tart rename $1 NEW_NAME before using this command."
  fi
  case "$1" in
    setup)
      if [[ $# = 1 ]] && exists "$local_vm"; then
        check_local
      elif [[ $# = 1 && -e "$config/$local_vm.mac" ]]; then
        fail "Could not find the managed VM $local_vm. Check Tart before creating a new template."
      else
        prepare_template setup
      fi
      ;;
    update) prepare_template update ;;
    forward) forward_port "$2" ;;
    start) start_local ;;
    stop) stop_local ;;
    reset) reset_local ;;
    doctor) check_local ;;
    mcp)
      start_local </dev/null >&2
      require_safari_ready "$local_vm"
      unlock_lifecycle
      exec tart exec -i "$local_vm" "$worker" stdio
      ;;
  esac
}

case "${1:-}" in
  --help|-h) usage; exit 0 ;;
  configure) fail 'Pass the URL when opening a local MCP session.' ;;
esac
if is_local_command "${1:-}"; then
  local_command "$@"
  exit 0
fi

mode=hosted
case "${1:-}" in
  --local) mode=local; shift ;;
  --renew) mode=renew; shift ;;
  --from-template) mode=clone; shift ;;
esac
vm=${1:-accesslint-voiceover}
if (( $# > 2 )) || [[ ! "$vm" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] ||
  [[ "$mode" = local && $# -gt 1 ]] || [[ "$mode" = clone && $# = 0 ]]; then
  usage >&2
  exit 2
fi
shopt -s nocasematch
case "$vm" in
  "$template"|"$local_vm"|"$local_vm"-backup-*) fail "The VM name $vm is reserved for local template management." ;;
esac
if is_local_command "$vm" && ! exists "$vm"; then
  fail "Choose a VM name other than $vm."
fi
shopt -u nocasematch
if [[ "$mode" = clone ]]; then
  lock_lifecycle
  require_template
  ! exists "$vm" || fail 'Use a new hosted VM name for --from-template.'
  tart clone "$template" "$vm"
  unlock_lifecycle
elif ! exists "$vm"; then
  tart clone ghcr.io/cirruslabs/macos-golden-gate-base:latest "$vm"
fi
start_guest "$vm"
if [[ "$mode" != hosted && "$mode" != renew ]]; then require_local "$vm"; fi
if [[ "$mode" != clone ]]; then
  install_guest "$vm"
  tart exec "$vm" /usr/bin/sudo -n /usr/bin/safaridriver --enable
fi
if [[ "$mode" = local ]]; then
  echo 'Local worker installed. Enable VoiceOver and AppleScript control in the guest, then authorize the observer.'
  echo "tart exec $vm $worker authorize"
  echo "tart exec $vm $worker authorize-preview"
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
echo 'Start VoiceOver in the VM and allow AppleScript control in VoiceOver Utility. Grant AccessLint VoiceOver Observer Automation for VoiceOver, Accessibility (Device Control and Data Access on macOS 27.2), and Screen Recording.'
tart exec "$vm" "$brew_bin" services "$service_action" "$formula" --file=/opt/homebrew/etc/voiceover-mcp/homebrew.mxcl.voiceover-mcp.plist
if ! tart exec "$vm" "$worker" wait; then
  echo "Check the worker with: tart exec $vm $worker doctor" >&2
  echo "If permissions are ready, allow time for DNS and retry: tart exec $vm $worker wait" >&2
  exit 1
fi
