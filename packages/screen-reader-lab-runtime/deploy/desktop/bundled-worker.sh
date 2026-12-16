export PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset TART_HOME
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
tart="$root/runtime/tart.app/Contents/MacOS/tart"
[[ -x "$tart" ]] || fail 'The bundled Tart app is missing. Reinstall Screen Reader Lab.'

select_worker() {
  local home
  home=$("$tart" exec "$vm" /usr/bin/printenv HOME)
  [[ "$home" = /Users/* ]] || fail 'Could not locate the guest account.'
  digest=$(/usr/bin/plutil -extract payload raw -o - "$root/release.json")
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || fail 'Invalid Screen Reader Lab payload digest.'
  destination="$home/Library/Application Support/AccessLint/ScreenReaderLab/workers/$digest"
  worker="$destination/guest/voiceover-worker"
  case "$command" in
    mcp|doctor|connect|verify|authorize)
      "$tart" exec "$vm" /bin/test -x "$worker" || fail 'Run Screen Reader Lab setup to install the matching worker in the VM.'
      ;;
  esac
}

install_worker() (
  cd "$root"
  version=$(/usr/bin/plutil -extract worker raw -o - release.json)
  printf '%s  payload.sha256\n' "$digest" | /usr/bin/shasum -a 256 --status -c -
  /usr/bin/shasum -a 256 -c payload.sha256 >/dev/null
  if "$tart" exec "$vm" /bin/test -d "$destination"; then
    "$tart" exec -i "$vm" /bin/bash -s -- "$destination" "$digest" "$version" < host/install-worker.sh
    exit
  fi
  chunks=$(mktemp -d)
  trap 'rm -rf "$chunks"' EXIT
  cut -c 67- payload.sha256 > "$chunks/files"
  COPYFILE_DISABLE=1 /usr/bin/tar -czf - -T "$chunks/files" payload.sha256 | /usr/bin/split -b 4m - "$chunks/part"
  checksum=$(cat "$chunks"/part* | /usr/bin/shasum -a 256 | cut -d ' ' -f1)
  upload=$("$tart" exec "$vm" /usr/bin/mktemp /tmp/accesslint-worker.XXXXXXXX)
  [[ "$upload" =~ ^/tmp/accesslint-worker\.[[:alnum:]]+$ ]] || fail 'Could not stage the guest worker.'
  trap 'rm -rf "$chunks"; "$tart" exec "$vm" /bin/rm -f "$upload" || true' EXIT
  for part in "$chunks"/part*; do
    "$tart" exec -i "$vm" /bin/sh -c 'cat >> "$1"' append "$upload" < "$part"
  done
  "$tart" exec -i "$vm" /bin/bash -s -- "$destination" "$digest" "$version" "$upload" "$checksum" < host/install-worker.sh
)
