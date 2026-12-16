#!/bin/bash
set -euo pipefail

umask 077
export TART_NO_AUTO_PRUNE=1
base=ghcr.io/cirruslabs/macos-golden-gate-base@sha256:75b5f048b350c584f2cdfde31671debc952463cfeb3258211a773539369afae1
vm=accesslint-voiceover-local
config="$HOME/Library/Application Support/AccessLint/VoiceOverVM"
identity="$config/$vm.mac"
tart=tart
worker=/opt/homebrew/bin/voiceover-mcp

install_worker() {
  "$tart" exec "$vm" /opt/homebrew/bin/brew install accesslint/tap/voiceover-mcp
}

usage() {
  cat <<'USAGE'
Usage: voiceover-vm setup [--preview]  Create or repair the VM. Request Screen Recording only with --preview.
       voiceover-vm doctor             Check the worker and VoiceOver without prompting.
       voiceover-vm start              Start the existing VM.
       voiceover-vm stop               Shut down after session cleanup.
       voiceover-vm reset              Back up the VM and set up a fresh one.
       voiceover-vm forward PORT       Forward a development server to the guest.
       voiceover-vm mcp                Serve local MCP over stdio.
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
  "$tart" get "$vm" --format json | /usr/bin/plutil -extract "$1" raw -o - -
}

create_vm() {
  echo "Creating $vm from the macOS image…"
  "$tart" clone "$base" "$vm"
  local mac
  mac=$(vm_field MACAddress)
  [[ -n "$mac" ]] || fail "Tart did not report an identity for $vm."
  printf '%s\n' "$mac" > "$identity"
}

require_managed() {
  [[ -s "$identity" ]] || fail "Refusing to use an unrelated VM named $vm."
  [[ "$(vm_field MACAddress)" = "$(<"$identity")" ]] || fail "The identity of $vm changed. Check the VM before continuing."
}

start_guest() {
  local logs deadline
  case "$(vm_field State)" in
    stopped)
      logs="$HOME/Library/Logs/AccessLint"
      mkdir -p "$logs"
      set -m
      nohup "$tart" run "$vm" >>"$logs/$vm.log" 2>&1 </dev/null &
      set +m
      ;;
    running) ;;
    *) fail "Cannot start $vm in its current state." ;;
  esac
  deadline=$((SECONDS + 180))
  until "$tart" exec "$vm" /usr/bin/true >/dev/null 2>&1; do
    if (( SECONDS >= deadline )); then
      fail "The guest agent on $vm did not become available. Check the guest login and $HOME/Library/Logs/AccessLint/$vm.log."
    fi
    sleep 2
  done
}

stop_guest() {
  require_idle
  if ! "$tart" exec -i "$vm" /bin/bash -s <<'GUEST'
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
    fail "Could not disable app restoration in $vm. The VM is still running."
  fi
  require_idle
  "$tart" stop "$vm"
}

require_safari_ready() {
  if ! "$tart" exec -i "$vm" /bin/bash -s <<'GUEST'
set -eo pipefail
/bin/ps -ww -U "$(/usr/bin/id -u)" -o ucomm=,args= |
  /usr/bin/awk '$1 == "Safari" && !/ --automation( |$)/ { exit 1 }'
GUEST
  then
    fail "Could not confirm Safari is ready for automation. Quit Safari in $vm and reconnect Screen Reader Lab."
  fi
}

require_local() {
  if ! "$tart" exec -i "$vm" /bin/sh -s <<'GUEST'
root="$HOME/Library/Application Support/AccessLint/VoiceOverMCP"
agent="$HOME/Library/LaunchAgents/homebrew.mxcl.voiceover-mcp.plist"
test ! -e "$root/enrollment.json" && test ! -L "$root/enrollment.json" &&
  test ! -e "$agent" && test ! -L "$agent"
GUEST
  then
    fail "Could not confirm $vm is free of hosted enrollment and services. Use a dedicated local VM."
  fi
}

require_idle() {
  if ! "$tart" exec -i "$vm" /bin/sh -s <<'GUEST'
lease="$HOME/Library/Application Support/AccessLint/VoiceOverMCP/desktop/desktop.lease"
journal="$HOME/Library/Caches/com.accesslint.voiceover/desktop.lock"
test ! -e "$lease" && test ! -L "$lease" && test ! -e "$journal" && test ! -L "$journal"
GUEST
  then
    fail "Close the session and wait for verified cleanup on $vm before continuing."
  fi
}

start_voiceover() {
  local deadline
  if ! "$tart" exec "$vm" /usr/bin/pgrep -x VoiceOver >/dev/null; then
    "$tart" exec "$vm" /usr/bin/defaults write com.apple.VoiceOverTraining doNotShowSplashScreen -bool true
    "$tart" exec "$vm" /usr/bin/open -b com.apple.VoiceOver
  fi
  deadline=$((SECONDS + 30))
  until "$tart" exec "$vm" /usr/bin/lsappinfo find bundleID=com.apple.VoiceOver | grep -q '^ASN:'; do
    if (( SECONDS >= deadline )); then
      fail "VoiceOver did not start in $vm. Check the guest desktop and rerun voiceover-vm setup."
    fi
    sleep 1
  done
}

check_worker() {
  if ! "$tart" exec -i "$vm" "$worker" stdio </dev/null; then
    fail "Could not start the worker over stdio in $vm. Run voiceover-vm setup."
  fi
  if ! "$tart" exec "$vm" "$worker" "$@"; then
    fail "Check the permissions in $vm and rerun voiceover-vm setup${2:+ $2} in Terminal."
  fi
}

setup() {
  require_idle
  echo "Installing the VoiceOver worker in ${vm}…"
  install_worker
  "$tart" exec "$vm" /usr/bin/sudo -n /usr/bin/safaridriver --enable
  start_voiceover
  if [[ -t 0 ]]; then
    echo "In $vm, the default username and password are both 'admin'. Never enter your Mac's password in the VM." >&2
    check_worker authorize "$@"
  else
    check_worker verify "$@"
  fi
}

forward_port() {
  local port=$1 address mac
  address=$("$tart" ip "$vm" --resolver=agent --wait=30) || fail "Could not get the IP address of $vm."
  [[ "$address" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || fail "Tart did not return an IPv4 address for $vm."
  mac=$(<"$identity")
  unlock_lifecycle
  echo "Once SSH connects, open http://127.0.0.1:$port/ in $vm. Press Ctrl-C to stop forwarding." >&2
  exec ssh -NT -F none -o ExitOnForwardFailure=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 \
    -o "HostKeyAlias=$vm-${mac//:/}" -R "127.0.0.1:$port:localhost:$port" "admin@$address"
}

bundled=false
if [[ ${1:-} = --bundled ]]; then
  shift
  bundled=true
  source "$(dirname "$0")/bundled-worker.sh"
else
  export PATH="$PATH:/opt/homebrew/bin"
fi

command=${1:-}
case "$command" in
  -h|--help) usage; exit 0 ;;
  setup)
    [[ $# = 1 || ( $# = 2 && ${2:-} = --preview ) ]] || fail 'Usage: voiceover-vm setup [--preview]'
    ;;
  forward)
    [[ $# = 2 && ${2:-} =~ ^[1-9][0-9]{0,4}$ && $2 -le 65535 ]] || fail 'Usage: voiceover-vm forward PORT (1-65535)'
    ;;
  start|stop|doctor|reset|mcp) [[ $# = 1 ]] || fail "Usage: voiceover-vm $command" ;;
  *) usage >&2; exit 2 ;;
esac

lock_lifecycle
if "$tart" get "$vm" >/dev/null 2>&1; then
  require_managed
elif [[ -e "$identity" ]]; then
  fail "Could not find the managed VM $vm. Check Tart before continuing."
elif [[ "$command" = setup ]]; then
  create_vm
elif [[ "$command" = stop ]]; then
  exit 0
else
  fail "Run voiceover-vm setup to create $vm."
fi

if [[ "$command" = stop || "$command" = reset ]]; then
  if [[ "$(vm_field State)" = running ]]; then
    require_local
    stop_guest
  fi
  [[ "$(vm_field State)" = stopped ]] || fail "Could not stop $vm."
  if [[ "$command" = stop ]]; then exit 0; fi
  backup="$vm-backup-$(date +%Y%m%d-%H%M%S)"
  "$tart" rename "$vm" "$backup"
  echo "Saved the old VM as $backup."
  rm -f "$identity"
  create_vm
fi

start_guest </dev/null >&2
require_local
case "$command" in
  start) exit 0 ;;
  forward) forward_port "$2" ;;
esac

require_safari_ready
if $bundled; then
  select_worker
fi
case "$command" in
  mcp)
    unlock_lifecycle
    exec "$tart" exec -i "$vm" "$worker" stdio
    ;;
  doctor) check_worker verify ;;
  setup|reset)
    shift
    setup "$@"
    ;;
esac
echo "VoiceOver is ready in $vm."
