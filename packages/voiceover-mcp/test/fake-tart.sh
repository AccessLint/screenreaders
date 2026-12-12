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
      /bin/sh)
        if [[ "$2" = -s ]]; then
          HOME="$guest" /bin/sh -s
        else
          test -f "$guest/installed"
        fi
        ;;
      /opt/homebrew/bin/brew)
        case "$2" in
          install) touch "$guest/installed" ;;
          list) echo "voiceover-mcp 0.2.0" ;;
          services|upgrade|update) ;;
          *) exit 2 ;;
        esac
        ;;
      /opt/homebrew/bin/voiceover-mcp)
        case "$2" in
          authorize) test ! -e "$HOME/pending" ;;
          stdio)
            [[ $# = 2 && ! -e "$HOME/old-worker" ]] || exit 1
            cat
            ;;
          enroll|wait) ;;
          *) exit 2 ;;
        esac
        ;;
      /usr/bin/defaults|/usr/bin/sudo) ;;
      *) exit 2 ;;
    esac
    ;;
  *) exit 2 ;;
esac
