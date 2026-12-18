usage() {
  case "${1:-}" in
    setup|doctor|pause|stop) echo "Usage: ./scripts/screen-reader-lab hosted $1" ;;
    connect) echo 'Usage: ./scripts/screen-reader-lab hosted connect [--renew]' ;;
    *) echo 'Usage: ./scripts/screen-reader-lab hosted COMMAND [options]'; echo 'Run ./scripts/screen-reader-lab hosted --help for commands.' ;;
  esac
}

command_help() {
  usage "$1"
  case "$1" in
    setup) echo 'Prepare the dedicated VM with live preview. Approve permissions inside the guest.' ;;
    connect)
      echo 'Pair or resume the worker. Keep the verification code in Terminal.'
      echo 'To pair again, disconnect the previous registration in AccessLint first.'
      echo 'Then run ./scripts/screen-reader-lab hosted connect --renew.'
      ;;
    doctor) echo 'Verify the VoiceOver cursor and check the service and tunnel.' ;;
    pause) echo 'Stop the worker and tunnel while keeping the pairing.' ;;
    stop) echo 'Pause the worker and shut down the idle VM.' ;;
  esac
  echo "Example on the host Mac: ./scripts/screen-reader-lab hosted $1"
}

parse_hosted_cli() {
  if [[ $# = 2 && ( $2 = -h || $2 = --help ) ]]; then
    case "$command" in
      setup|connect|doctor|pause|stop) command_help "$command"; exit 0 ;;
    esac
  fi
  case "$command" in
    -h|--help)
      if [[ $# = 1 ]]; then
        cat <<'USAGE'
Usage: ./scripts/screen-reader-lab hosted COMMAND [options]

On the host Mac, run one of these commands from the extracted runtime directory.
  ./scripts/screen-reader-lab hosted setup              Prepare the dedicated VM with live preview.
  ./scripts/screen-reader-lab hosted connect [--renew]  Pair or resume the service.
  ./scripts/screen-reader-lab hosted doctor             Verify the cursor and check the hosted connection.
  ./scripts/screen-reader-lab hosted pause              Stop the service and tunnel while keeping the pairing.
  ./scripts/screen-reader-lab hosted stop               Pause the service and shut down the idle VM.

Use ./scripts/screen-reader-lab hosted COMMAND --help for an example or --version for version information.
USAGE
        exit 0
      fi
      ;;
    --version)
      if [[ $# = 1 ]]; then
        local worker interface
        if ! worker=$(/usr/bin/plutil -extract worker raw -expect string -o - "$root/release.json" 2>/dev/null) ||
          ! interface=$(/usr/bin/plutil -extract interfaceVersion raw -expect integer -o - "$root/release.json" 2>/dev/null) ||
          [[ -z "$worker" ]]; then
          echo 'screen-reader-lab hosted --version: Missing runtime versions. Reinstall Screen Reader Lab.' >&2
          exit 1
        fi
        echo "screen-reader-lab hosted worker $worker (JSONL interface $interface)"
        exit 0
      fi
      ;;
    connect)
      if [[ $# = 1 || ( $# = 2 && $2 = --renew ) ]]; then
        if [[ ! -t 2 ]]; then
          echo "Run ./scripts/screen-reader-lab hosted connect${2:+ $2} in Terminal to keep the pairing code private." >&2
          exit 1
        fi
        return 0
      fi
      ;;
    setup|doctor|pause|stop) if [[ $# = 1 ]]; then return 0; fi ;;
  esac
  usage "$command" >&2
  exit 2
}

vm=accesslint-voiceover-hosted
structured=false
request=
build=
start=false
resume=false
renew=false

event() {
  printf '{"version":1,"operationId":"%s","targetId":"%s","type":"%s",%s}\n' "$operation" "$vm" "$1" "$2" >&3
}

finish() {
  if [[ ${2:-} = locked ]]; then unlock_lifecycle; fi
  if [[ "$1" != 0 ]]; then
    if [[ "$failure" = tunnel_dns_unavailable ]]; then
      event failed '"code":"connection_unconfirmed","reason":"dns"'
    else
      event failed "\"code\":\"$failure\""
    fi
  fi
}

progress() {
  if $structured; then event progress "\"step\":\"$1\""; fi
}

cancel() {
  failure=cancelled
  exit 130
}

download_progress() {
  local line percent last=-1 disk=false
  local header='^pulling disk \([0-9]+\.[0-9] GB compressed\)\.\.\.$'
  local percentage='^(100|[1-9]?[0-9])%$'
  rm -f "$1"
  progress creating
  while IFS= read -r line; do
    if [[ "$line" =~ $header ]]; then
      if $interrupted; then kill -INT "$clone_pid" 2>/dev/null || true; fi
      disk=true
    elif [[ "$line" = 'pulling NVRAM...' ]]; then
      disk=false
    elif $disk && [[ "$line" =~ $percentage ]]; then
      percent=${BASH_REMATCH[1]}
      if (( percent > last )); then
        event progress "\"step\":\"creating\",\"diskPercent\":$percent"
        last=$percent
      fi
    fi
  done
}

download_guest() {
  local clone_pid interrupted=false pipe="$config/$operation.progress"
  mkfifo "$pipe"
  set -m
  "$tart" clone "$base" "$vm" </dev/null >"$pipe" 3>&- &
  clone_pid=$!
  set +m
  trap 'interrupted=true; kill -INT "$clone_pid" 2>/dev/null || true' USR1
  download_progress "$pipe" <"$pipe"
  if ! wait "$clone_pid"; then
    $interrupted || exit 1
    wait "$clone_pid" || cancel
  fi
  trap 'interrupted=true' USR1
  record_identity
  trap cancel USR1
  if $interrupted; then cancel; fi
}

valid_permission() {
  case "$1" in
    automation|accessibility|voiceover-applescript|screen-recording) return 0 ;;
    *) return 1 ;;
  esac
}

valid_build() {
  [[ "$1" =~ ^[1-9][0-9]{0,14}$ ]]
}

if [[ ${1:-} = --jsonl ]]; then
  structured=true
  operation=${3:-}
  [[ "$operation" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]] || exit 2
  exec 3>&1 >/dev/null 2>&1
  trap 'finish "$?"' EXIT
  failure=incompatible_version
  [[ "$2" = 1 && "$(/usr/bin/plutil -extract interfaceVersion raw -expect integer -o - "$root/release.json")" = 1 ]] || exit 2
  failure=invalid_arguments
  command=${4:-}
  shift 4 || exit 2
  case "$command" in
    setup|verify) ;;
    connect)
      if [[ ${1:-} = --build ]]; then
        build=${2:-}
        valid_build "$build" || exit 2
        shift 2
      fi
      ;;
    sync)
      build=${1:-}
      valid_build "$build" || exit 2
      shift
      case "${1:-}" in
        --start) start=true; shift ;;
        --resume) resume=true; shift ;;
        --renew) renew=true; shift ;;
      esac
      if ! $renew && [[ ${1:-} = --request ]]; then
        request=${2:-}
        valid_permission "$request" || exit 2
        shift 2
      fi
      ;;
    authorize)
      request=${1:-}
      valid_permission "$request" || exit 2
      shift
      ;;
    *) exit 2 ;;
  esac
  [[ $# = 0 || ( $# = 1 && $1 = --preview ) ]] || exit 2
else
  command=${1:-}
  parse_hosted_cli "$@"
  shift
fi

failure=runtime_unavailable
source "$root/host/managed-vm.sh"
source "$root/host/bundled-worker.sh"
export TART_HOME="$config/hosted"
cd "$root"

check_worker() {
  "$tart" exec "$vm" "$worker" "$@"
}

service() {
  "$tart" exec -i "$vm" /bin/bash -s -- "$1" "$worker" "${@:2}" < host/hosted-service.sh
}

read_pairing() {
  local line state=pending
  local code='^code ([A-Z0-9]{8}) ([1-9][0-9]{12})$'
  local approval='https://app.accesslint.com/settings/voiceover_workers'
  rm -f "$1"
  while IFS= read -r line; do
    if [[ "$state" = pending && "$line" =~ $code ]]; then
      event pairing "\"userCode\":\"${BASH_REMATCH[1]}\",\"expiresAt\":${BASH_REMATCH[2]},\"verificationURL\":\"$approval\""
      state=waiting
    else
      case "$state:$line" in
        pending:approved|waiting:approved)
          state=approved
          progress provisioning
          ;;
        approved:ready) state=ready ;;
        waiting:denied|waiting:expired|pending:revoked|waiting:revoked|approved:revoked)
          failure="pairing_$line"
          return 1
          ;;
        *) return 1 ;;
      esac
    fi
  done
  [[ "$state" = ready && -z "$line" ]]
}

pair_guest() {
  local pid pipe="$config/$operation.pairing"
  failure=pairing_failed
  progress pairing
  mkfifo "$pipe"
  "$tart" exec "$vm" "$worker" pair </dev/null >"$pipe" 3>&- &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; cancel' USR1
  if ! read_pairing "$pipe" <"$pipe"; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
    exit 1
  fi
  wait "$pid"
  trap cancel USR1
}

confirm_connection() {
  local pid
  failure=connection_unconfirmed
  progress connecting
  "$tart" exec "$vm" "$worker" wait </dev/null 3>&- &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; cancel' USR1
  wait "$pid" || {
    case $? in
      68) failure=tunnel_dns_unavailable ;;
      77) failure=pairing_revoked ;;
    esac
    exit 1
  }
  trap cancel USR1
  if [[ "$command" = sync ]]; then
    sync_result connected
  else
    event completed '"connected":true'
  fi
}

sync_result() {
  event sync "\"state\":\"$1\""
  exit 0
}

check_busy_registration() {
  local registration
  failure=connection_unconfirmed
  registration=$(check_worker registration)
  case "$registration" in
    pairing_revoked) failure=pairing_revoked ;;
    paired)
      if [[ ${1:-} = test_active ]]; then failure=test_active; else sync_result busy; fi
      ;;
    worker_unknown) failure=worker_unknown ;;
  esac
  exit 1
}

check_hosted_desktop() {
  local result
  if desktop_idle "$1"; then return; fi
  failure=desktop_unavailable
  if [[ "$command" = setup ]]; then install_worker; fi
  result=$(check_worker recover-desktop)
  case "$result" in
    idle) if desktop_idle "$1"; then return; fi ;;
    cleanup_required|cleanup_safari|test_active) failure=$result ;;
    busy) ;;
    *) failure=worker_unknown; exit 1 ;;
  esac
  if [[ "$command" = sync ]] && ! $renew && [[ "$failure" = desktop_unavailable || "$failure" = test_active ]]; then
    check_busy_registration "$failure"
  fi
  exit 1
}

sync_guest() {
  local status result
  case "$state" in
    stopped)
      if ! $start; then sync_result stopped; fi
      progress starting
      start_guest </dev/null >&2
      progress checking
      ;;
    running)
      progress checking
      wait_for_guest </dev/null >&2
      ;;
    *) exit 1 ;;
  esac
  select_worker
  failure=worker_unknown
  status=$(service inspect "$build")
  case "$status" in
    unpaired) sync_result unpaired ;;
    paused) if ! $resume && ! $renew; then sync_result paused; fi ;;
    current) if ! $renew; then confirm_connection; fi ;;
    upgrade|recover) ;;
    *) exit 1 ;;
  esac

  failure=update_failed
  progress installing
  install_worker
  check_hosted_desktop sync
  if $renew; then
    set -- renew --build "$build"
  else
    set -- sync --build "$build"
    if $resume; then set -- "$@" --resume; fi
    if [[ -n "$request" ]]; then set -- "$@" --request "$request"; fi
  fi
  failure=recovery_required
  trap '' USR1
  progress updating
  result=$(check_worker "$@")
  trap cancel USR1
  if $renew; then
    case "$result" in
      unpaired) sync_result unpaired ;;
      busy) failure=desktop_unavailable ;;
      connection_unconfirmed|worker_unknown|recovery_required) failure=$result ;;
    esac
    exit 1
  fi
  case "$result" in
    ready) confirm_connection ;;
    busy) check_busy_registration ;;
    paused) sync_result paused ;;
    worker_unknown|update_failed|update_rolled_back|recovery_required|connection_unconfirmed|pairing_revoked|permission_check_failed)
      failure=$result
      exit 1
      ;;
    *)
      valid_permission "$result" || exit 1
      event permissionRequired "\"permission\":\"$result\""
      exit 0
      ;;
  esac
}

failure=lifecycle_busy
lock_lifecycle
if $structured; then
  trap 'finish "$?" locked' EXIT
  trap cancel USR1
fi
failure=identity_mismatch
if "$tart" get "$vm" >/dev/null 2>&1; then
  require_managed
elif [[ -e "$identity" || -L "$identity" || -e "$TART_HOME/vms/$vm" || -L "$TART_HOME/vms/$vm" ]]; then
  fail "Could not find the managed VM $vm. Check Tart before continuing."
elif [[ "$command" = sync ]]; then
  sync_result absent
elif [[ "$command" = setup ]]; then
  failure=creation_failed
  if $structured; then download_guest; else create_vm; fi
else
  failure=setup_required
  fail 'Run ./scripts/screen-reader-lab hosted setup first.'
fi

failure=guest_unavailable
state=$(vm_field State)
if [[ "$command" = sync ]]; then sync_guest; fi
if $structured && [[ "$command" != setup ]]; then
  [[ "$state" = running ]] || fail 'The hosted VM is not running.'
  progress checking
else
  if [[ "$state" = stopped ]]; then
    case "$command" in
      stop) exit 0 ;;
      doctor|pause) fail 'The hosted VM is stopped.' ;;
    esac
  fi
  progress starting
  start_guest </dev/null >&2
fi
failure=worker_unavailable
select_worker
failure=desktop_unavailable
if $structured; then check_hosted_desktop ""; else require_idle; fi
case "$command" in
  pause|stop)
    service pause
    if [[ "$command" = stop ]]; then stop_guest; fi
    exit 0
    ;;
  setup|connect|verify|authorize)
    failure=service_not_paused
    if $structured && [[ "$command" = connect ]] && service status; then
      confirm_connection
      exit 0
    fi
    service require-paused
    ;;
esac

failure=safari_unavailable
require_safari_ready
if $structured; then
  if [[ "$command" = setup ]]; then
    failure=preparation_failed
    progress installing
    prepare_guest
    progress checking
  fi
  failure=permission_check_failed
  set -- --preview
  if [[ -n "$request" ]]; then set -- "$@" --request "$request"; fi
  result=$(check_worker permissions "$@")
  if [[ "$result" != verified ]]; then
    valid_permission "$result" || exit 1
    event permissionRequired "\"permission\":\"$result\""
  elif [[ "$command" = connect ]]; then
    pair_guest
    failure=desktop_unavailable
    require_idle
    failure=service_start_failed
    service start "$build"
    confirm_connection
  else
    event completed '"cursorVerified":true'
  fi
  exit 0
fi
case "$command" in
  setup)
    echo 'Approve Automation and Accessibility for AccessLint VoiceOver Observer inside the hosted VM.' >&2
    echo 'In VoiceOver Utility, allow VoiceOver to be controlled with AppleScript.' >&2
    echo 'For live preview, grant the observer Screen & System Audio Recording inside the hosted VM.' >&2
    setup --preview >&2
    echo 'VoiceOver is ready. Run ./scripts/screen-reader-lab hosted connect to pair with AccessLint.'
    ;;
  connect)
    install_worker >&2
    start_voiceover >&2
    check_worker verify --preview >&2
    echo 'Approve this Mac and its test websites in AccessLint. Keep the verification code out of chat.' >&2
    "$tart" exec -t "$vm" "$worker" enroll "$@" >&2
    service start >&2
    check_worker wait >&2 || fail 'Connection unconfirmed. Run ./scripts/screen-reader-lab hosted doctor or pause the service.'
    echo 'The hosted service is running in the VM. You can close this terminal.'
    ;;
  doctor)
    check_worker verify --preview
    service status
    check_worker wait
    ;;
esac
