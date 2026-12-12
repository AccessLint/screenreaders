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
       voiceover-vm setup | update | start | stop | reset | doctor | mcp
       voiceover-vm configure TEST_URL | configure --clear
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
      nohup tart run "$name" >>"$logs/$name.log" 2>&1 </dev/null &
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
test ! -e "$lease" && test ! -L "$lease"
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
    fail 'Run voiceover-vm setup to finish preparing the template.'
  fi
  require_managed "$template"
  [[ "$(vm_field "$template" State)" = stopped ]] || fail 'The template must be stopped. Run voiceover-vm setup to finish.'
}

prepare_template() {
  [[ -z "${VOICEOVER_MCP_ARCHIVE:-}" ]] || fail 'The template uses the signed Homebrew worker. Use --local for a development archive.'
  if exists "$template"; then
    require_managed "$template"
    if [[ "$1" = setup && -s "$config/ready" && "$(vm_field "$template" State)" = stopped ]]; then
      echo 'The local VoiceOver template is ready.'
      return
    fi
  else
    [[ "$1" = setup ]] || fail 'Run voiceover-vm setup first.'
    rm -f "$config/ready"
    tart clone "$base" "$template"
    printf '%s\n' "$base" > "$config/base"
    remember_vm "$template"
  fi
  rm -f "$config/ready"
  start_guest "$template"
  require_local "$template"
  require_idle "$template"
  if [[ "$1" = update ]]; then
    tart exec "$template" "$brew_bin" update
    tart exec "$template" "$brew_bin" upgrade "$formula"
  elif ! tart exec "$template" /bin/sh -c 'test -x /opt/homebrew/bin/voiceover-mcp'; then
    install_guest "$template"
  fi
  tart exec "$template" /usr/bin/sudo -n /usr/bin/safaridriver --enable
  echo "In $template, start VoiceOver and enable AppleScript control in VoiceOver Utility."
  echo 'Allow AccessLint VoiceOver Observer to control VoiceOver and grant it Accessibility (Device Control and Data Access on macOS 27.2).'
  until tart exec "$template" "$worker" authorize; do
    [[ -t 0 ]] || fail 'Finish approval in the guest, then rerun voiceover-vm setup.'
    read -r -p 'Press Return when ready to check permissions again. ' _
  done
  require_local "$template"
  require_idle "$template"
  tart exec "$template" "$brew_bin" list --versions "$formula" > "$config/pending"
  [[ -s "$config/pending" ]] || fail 'The signed Homebrew worker is missing.'
  tart stop "$template"
  [[ "$(vm_field "$template" State)" = stopped ]] || fail 'The template did not stop.'
  mv -f "$config/pending" "$config/ready"
  echo 'The local VoiceOver template is ready. Run voiceover-vm configure TEST_URL, then voiceover-vm start.'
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
    tart stop "$local_vm"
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

check_url() {
  /usr/bin/ruby -ruri -e '
    url = URI.parse(ARGV.fetch(0)) rescue nil
    exit(url.is_a?(URI::HTTP) && !url.host.to_s.empty? && !url.userinfo && url.port.between?(1, 65535) && ARGV.first.size <= 8192)
  ' -- "$1" || fail 'Supply an exact HTTP or HTTPS test URL without credentials.'
}

is_local_command() {
  case "$1" in
    setup|update|start|stop|reset|doctor|configure|mcp) return 0 ;;
    *) return 1 ;;
  esac
}

local_command() {
  local test_url pending
  lock_lifecycle
  if [[ "$1" = configure ]]; then
    [[ $# = 2 ]] || fail 'Usage: voiceover-vm configure TEST_URL | configure --clear'
    if [[ "$2" != --clear ]]; then check_url "$2"; fi
  else
    [[ $# = 1 ]] || fail "Usage: voiceover-vm $1"
  fi
  if [[ "$1" = doctor || "$1" = mcp ]]; then
    [[ -s "$config/url" ]] || fail 'Run voiceover-vm configure TEST_URL first.'
    test_url=$(<"$config/url")
    check_url "$test_url"
  fi
  if exists "$1"; then
    fail "A VM named $1 already exists. Rename it with tart rename $1 NEW_NAME before using this command."
  fi
  case "$1" in
    configure)
      if [[ "$2" = --clear ]]; then
        rm -f "$config/url"
        echo 'Test URL cleared. Restart the plugin connection to apply it.'
      else
        pending=$(mktemp "$config/url.XXXXXXXX")
        printf '%s\n' "$2" > "$pending"
        mv -f "$pending" "$config/url"
        echo 'Test URL saved on this Mac. Restart the plugin connection to apply it.'
      fi
      ;;
    setup|update) prepare_template "$1" ;;
    start) start_local ;;
    stop) stop_local ;;
    reset) reset_local ;;
    doctor|mcp)
      if [[ "$1" = doctor ]]; then
        require_template
        echo "Template ready with $(<"$config/ready") on $(<"$config/base")."
      fi
      start_local </dev/null >&2
      if [[ "$1" = doctor ]]; then
        if ! printf '' | tart exec -i "$local_vm" "$worker" stdio --test-url "$test_url"; then
          fail 'The worker could not start with the configured test URL. Check the URL and retry.'
        fi
        tart exec "$local_vm" "$worker" authorize
        return
      fi
      unlock_lifecycle
      exec tart exec -i "$local_vm" "$worker" stdio --test-url "$test_url"
      ;;
  esac
}

case "${1:-}" in
  --help|-h) usage; exit 0 ;;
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
echo 'Start VoiceOver in the VM and allow AppleScript control in VoiceOver Utility. Grant AccessLint VoiceOver Observer Automation for VoiceOver and Accessibility (Device Control and Data Access on macOS 27.2).'
tart exec "$vm" "$brew_bin" services "$service_action" "$formula" --file=/opt/homebrew/etc/voiceover-mcp/homebrew.mxcl.voiceover-mcp.plist
if ! tart exec "$vm" "$worker" wait; then
  echo "Check the worker with: tart exec $vm $worker doctor" >&2
  echo "If permissions are ready, allow time for DNS and retry: tart exec $vm $worker wait" >&2
  exit 1
fi
