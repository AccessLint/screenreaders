#!/bin/bash
set -euo pipefail

if [[ ${BASH_SOURCE[0]} = "$0" && ! ( $# = 1 && $1 = mcp ) ]]; then
  echo 'Usage: provision-tart.sh mcp. Run ./scripts/screen-reader-lab local --help for VM commands.' >&2
  exit 2
fi
mode=local
command=$1
vm=accesslint-voiceover-local
host=$(dirname "${BASH_SOURCE[0]}")
source "$host/managed-vm.sh"
source "$host/bundled-worker.sh"

require_local() {
  if ! "$tart" exec -i "$vm" /bin/sh -s <<'GUEST'
root="$HOME/Library/Application Support/AccessLint"
for path in "$root/ScreenReaderLab/enrollment.json" "$root/VoiceOverMCP/enrollment.json"; do
  test ! -e "$path" && test ! -L "$path" || exit 1
done
legacy="$HOME/Library/LaunchAgents/homebrew.mxcl.voiceover-mcp.plist"
hosted="$HOME/Library/LaunchAgents/com.accesslint.voiceover.hosted.plist"
test ! -e "$legacy" && test ! -L "$legacy" &&
  test ! -e "$hosted" && test ! -L "$hosted"
GUEST
  then
    fail "Could not confirm $vm is free of hosted enrollment and services. Use a dedicated local VM."
  fi
}

check_worker() {
  if ! "$tart" exec -i "$vm" "$worker" stdio </dev/null; then
    fail "Could not start the worker over stdio in $vm. Run ./scripts/screen-reader-lab local setup."
  fi
  if ! "$tart" exec "$vm" "$worker" "$@"; then
    fail "Check the permissions in $vm and rerun ./scripts/screen-reader-lab local setup${2:+ $2} in Terminal."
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
  fail "Run ./scripts/screen-reader-lab local setup to create $vm."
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
select_worker
case "$command" in
  mcp)
    unlock_lifecycle
    exec "$tart" exec -i "$vm" "$worker" stdio
    ;;
  doctor) check_worker verify ;;
  setup|reset)
    shift
    if [[ -t 0 ]]; then
      echo "In $vm, the default username and password are both 'admin'. Never enter your Mac's password in the VM." >&2
    fi
    setup "$@"
    ;;
esac
echo "VoiceOver is ready in $vm."
