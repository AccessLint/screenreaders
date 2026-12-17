umask 077
set -E
trap 'exit 1' ERR
export TART_NO_AUTO_PRUNE=1
base=$(/usr/bin/plutil -extract image.reference raw -expect string -o - "$(dirname "${BASH_SOURCE[0]}")/runtime-dependencies.json")
config="$HOME/Library/Application Support/AccessLint/VoiceOverVM"
identity="$config/$vm.mac"

fail() {
  echo "screen-reader-lab $mode $command: $*" >&2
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
  echo "Creating $vm from the macOS image…" >&2
  "$tart" clone "$base" "$vm" >&2 || fail 'Could not prepare the macOS image. Check disk space and connectivity, then retry setup.'
  record_identity
}

record_identity() {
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
  local logs
  case "$(vm_field State)" in
    stopped)
      logs="$HOME/Library/Logs/AccessLint"
      mkdir -p "$logs"
      set -m
      nohup "$tart" run "$vm" >>"$logs/$vm.log" 2>&1 </dev/null 3>&- &
      set +m
      ;;
    running) ;;
    *) fail "Cannot start $vm in its current state." ;;
  esac
  wait_for_guest
}

wait_for_guest() {
  local deadline=$((SECONDS + 180))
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

desktop_idle() {
  "$tart" exec -i "$vm" /bin/sh -s -- "${1:-}" <<'GUEST'
root="$HOME/Library/Application Support/AccessLint"
for lease in "$root/ScreenReaderLab/desktop/desktop.lease" "$root/VoiceOverMCP/desktop/desktop.lease"; do
  if [ "${1:-}" = sync ] && [ "$lease" = "$root/ScreenReaderLab/desktop/desktop.lease" ] &&
     [ -f "$lease" ] && [ ! -L "$lease" ] && [ "$(plutil -extract id raw -o - "$lease" 2>/dev/null)" = worker-update ]; then
    continue
  fi
  test ! -e "$lease" && test ! -L "$lease" || exit 1
done
journal="$HOME/Library/Caches/com.accesslint.voiceover/desktop.lock"
test ! -e "$journal" && test ! -L "$journal"
GUEST
}

require_idle() {
  if ! desktop_idle; then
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
      fail "VoiceOver did not start in $vm. Check the guest desktop and run setup again."
    fi
    sleep 1
  done
}

prepare_guest() {
  require_idle
  echo "Installing the VoiceOver worker in ${vm}…" >&2
  install_worker >&2
  "$tart" exec "$vm" /usr/bin/sudo -n /usr/bin/safaridriver --enable >&2
  start_voiceover >&2
}

setup() {
  prepare_guest
  if [[ -t 0 ]]; then
    check_worker authorize "$@"
  else
    check_worker verify "$@"
  fi
}
