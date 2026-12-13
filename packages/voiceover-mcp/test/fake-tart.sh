#!/bin/bash
set -euo pipefail

echo "$*" >> "$HOME/calls"
case "$1" in
  ip)
    [[ "$(<"$HOME/$2/state")" = running && ! -e "$HOME/no-ip" ]] || exit 1
    echo '192.0.2.42'
    ;;
  get)
    [[ -d "$HOME/$2" ]] || exit 2
    printf '{"State":"%s","MACAddress":"%s"}\n' "$(<"$HOME/$2/state")" "$(<"$HOME/$2/id")"
    ;;
  clone)
    mkdir "$HOME/$3"
    echo stopped > "$HOME/$3/state"
    echo "$3-$RANDOM" > "$HOME/$3/id"
    echo 'cloned'
    ;;
  run)
    echo running > "$HOME/$2/state"
    ;;
  stop)
    echo stopped > "$HOME/$2/state"
    ;;
  rename)
    mv "$HOME/$2" "$HOME/$3"
    ;;
  exec)
    shift
    if [[ "$1" = -i ]]; then shift; fi
    guest="$HOME/$1"
    shift
    case "$1" in
      /usr/bin/true)
        for _ in {1..100}; do
          if [[ "$(<"$guest/state")" = running ]]; then exit 0; fi
          sleep 0.01
        done
        exit 1
        ;;
      /bin/bash)
        function /usr/bin/defaults {
          [[ "$*" = "write com.apple.loginwindow TALBlockSavingAndLaunch -bool true" ]] || exit 2
          [[ ! -e "$guest/write-failed" ]] || exit 1
          mkdir -p "$guest/Library/Preferences"
          echo '{"TALBlockSavingAndLaunch":true}' > "$guest/Library/Preferences/com.apple.loginwindow.plist"
        }
        function /bin/ps {
          if [[ -f "$guest/processes" ]]; then cat "$guest/processes"; fi
        }
        function /bin/sync { :; }
        export guest
        { declare -f /usr/bin/defaults /bin/ps /bin/sync; cat; } | HOME="$guest" /bin/bash -s
        ;;
      /bin/sh)
        HOME="$guest" /bin/sh -s
        ;;
      /opt/homebrew/bin/brew)
        case "$2" in
          install) touch "$guest/installed" ;;
          *) exit 2 ;;
        esac
        ;;
      /opt/homebrew/bin/voiceover-mcp)
        [[ -f "$guest/installed" ]] || exit 1
        case "$2" in
          authorize) touch "$HOME/authorized" ;;
          verify)
            [[ ! -e "$HOME/pending" || -e "$HOME/authorized" ]]
            ;;
          stdio)
            [[ $# = 2 && ! -e "$HOME/broken-stdio" ]] || exit 1
            cat
            ;;
          *) exit 2 ;;
        esac
        ;;
      /usr/bin/pgrep) test -e "$guest/voiceover" ;;
      /usr/bin/lsappinfo)
        [[ "$2 $3" = "find bundleID=com.apple.VoiceOver" && -f "$guest/voiceover" ]] || exit 2
        if [[ -e "$HOME/slow-launch" && ! -e "$guest/registered" ]]; then
          touch "$guest/registered"
        else
          echo 'ASN:0x0-0x51051-"VoiceOver":'
        fi
        ;;
      /usr/bin/open)
        case "$3" in
          com.apple.VoiceOver) touch "$guest/voiceover" ;;
          *) exit 2 ;;
        esac
        ;;
      /usr/bin/defaults|/usr/bin/sudo) ;;
      *) exit 2 ;;
    esac
    ;;
  *) exit 2 ;;
esac
