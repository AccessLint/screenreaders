source "$root/scripts/vm-cli.sh"

vm_version() {
  local worker plugin
  if ! worker=$(/usr/bin/plutil -extract worker raw -expect string -o - "$root/release.json" 2>/dev/null) || [[ -z "$worker" ]]; then
    echo 'screen-reader-lab local --version: Missing worker version. Reinstall Screen Reader Lab.' >&2
    exit 1
  fi
  if [[ -f "$root/plugin.json" ]]; then
    if ! plugin=$(/usr/bin/plutil -extract version raw -expect string -o - "$root/plugin.json" 2>/dev/null) || [[ -z "$plugin" ]]; then
      echo 'screen-reader-lab local --version: Missing plugin version. Reinstall Screen Reader Lab.' >&2
      exit 1
    fi
    echo "screen-reader-lab local plugin $plugin (worker $worker)"
  else
    echo "screen-reader-lab local worker $worker"
  fi
}

parse_local_cli "$@"
cd "$root"
if [[ $1 = mcp ]]; then
  if [[ ! -x "$root/runtime/bun" || ! -f "$root/host/tart-mcp.cjs" ]]; then
    echo 'screen-reader-lab local mcp: Missing bundled runtime. Reinstall Screen Reader Lab.' >&2
    exit 1
  fi
  exec /usr/bin/env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" XDG_CONFIG_HOME="$root/runtime" \
    "$root/runtime/bun" --no-install --no-env-file "$root/host/tart-mcp.cjs" "$root/host/provision-tart.sh"
fi
source "$root/host/provision-tart.sh"
