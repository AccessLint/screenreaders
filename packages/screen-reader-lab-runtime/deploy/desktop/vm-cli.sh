vm_usage() {
  case "${1:-}" in
    setup) echo 'Usage: ./scripts/screen-reader-lab local setup [--preview]' ;;
    forward) echo 'Usage: ./scripts/screen-reader-lab local forward PORT (1-65535)' ;;
    doctor|start|stop|reset|mcp) echo "Usage: ./scripts/screen-reader-lab local $1" ;;
    *) echo 'Usage: ./scripts/screen-reader-lab local COMMAND [options]'; echo 'Run ./scripts/screen-reader-lab local --help for commands.' ;;
  esac
}

vm_help() {
  local example=$1
  vm_usage "$1"
  case "$1" in
    setup)
      echo 'Create or repair the local VM. Approve permissions inside the guest.'
      echo 'Use --preview to include Screen Recording for live preview.'
      example='setup --preview'
      ;;
    doctor) echo 'Check the worker and VoiceOver without prompting.' ;;
    mcp) echo 'Serve the local MCP tools over standard input and output.' ;;
    start) echo 'Start the existing VM.' ;;
    stop) echo 'Shut down the VM after session cleanup.' ;;
    reset) echo 'Back up the VM and set up a fresh one.' ;;
    forward)
      echo 'Forward a local server to the same port in the guest. Press Ctrl-C to stop.'
      example='forward 3000'
      ;;
  esac
  echo "Example on the host Mac: ./scripts/screen-reader-lab local $example"
}

parse_local_cli() {
  local action=${1:-}
  if [[ $# = 2 && ( $2 = -h || $2 = --help ) ]]; then
    case "$action" in
      setup|doctor|start|stop|reset|forward|mcp) vm_help "$action"; exit 0 ;;
    esac
  fi
  case "$action" in
    -h|--help)
      if [[ $# = 1 ]]; then
        cat <<'USAGE'
Usage: ./scripts/screen-reader-lab local COMMAND [options]

On the host Mac, run one of these commands from the plugin or runtime directory.
  ./scripts/screen-reader-lab local setup [--preview]  Create or repair the local VM.
  ./scripts/screen-reader-lab local doctor             Check the worker and VoiceOver without prompting.
  ./scripts/screen-reader-lab local mcp                Serve the local MCP tools over stdio.
  ./scripts/screen-reader-lab local start              Start the existing VM.
  ./scripts/screen-reader-lab local stop               Shut down after session cleanup.
  ./scripts/screen-reader-lab local reset              Back up the VM and set up a fresh one.
  ./scripts/screen-reader-lab local forward PORT       Forward a development server to the guest.

Use ./scripts/screen-reader-lab local COMMAND --help for an example or --version for version information.
USAGE
        exit 0
      fi
      ;;
    --version) if [[ $# = 1 ]]; then vm_version; exit 0; fi ;;
    setup) if [[ $# = 1 || ( $# = 2 && $2 = --preview ) ]]; then return 0; fi ;;
    forward) if [[ $# = 2 && $2 =~ ^[1-9][0-9]{0,4}$ && $2 -le 65535 ]]; then return 0; fi ;;
    start|stop|doctor|reset|mcp) if [[ $# = 1 ]]; then return 0; fi ;;
  esac
  vm_usage "$action" >&2
  exit 2
}
