#!/bin/bash
set -euo pipefail

echo "$*" >> "$HOME/calls"
printf '%s\n' "${TART_HOME:-}" >> "$HOME/tart-homes"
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
    if [[ -e "$HOME/slow-start" ]]; then
      interrupted=false
      trap 'interrupted=true' INT
      touch "$HOME/starting"
      for _ in {1..100}; do $interrupted && break; sleep 0.02; done
    fi
    trap 'touch "$HOME/clone-interrupted"; exit 130' INT
    echo 'pulling disk (32.0 GB compressed)...'
    if [[ ! -e "$HOME/slow-start" ]]; then echo '42%'; fi
    if [[ -e "$HOME/slow-clone" || -e "$HOME/slow-start" ]]; then
      for _ in {1..100}; do sleep 0.02; done
    fi
    echo '100%'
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
      /usr/bin/printenv) echo /Users/admin ;;
      /bin/test)
        case "$2" in
          -d) [[ -d "$guest$3" ]] ;;
          -x) [[ -x "$guest$3" ]] ;;
          *) exit 2 ;;
        esac
        ;;
      /usr/bin/mktemp) echo /tmp/accesslint-worker.fixture ;;
      /bin/rm)
        [[ "$2" = -f && "$3" = /tmp/accesslint-worker.fixture ]] || exit 2
        rm -f "$guest/upload"
        ;;
      /Users/admin/*/guest/voiceover-worker)
        [[ -x "$guest$1" ]] || exit 1
        case "$2" in
          permissions)
            [[ ! -t 0 ]] || exit 2
            if [[ -f "$guest/permission" ]]; then
              cat "$guest/permission"
            else
              echo automation
            fi
            ;;
          authorize) touch "$HOME/authorized" ;;
          verify) [[ ! -e "$HOME/pending" || -e "$HOME/authorized" ]] ;;
          pair)
            [[ $# = 2 && ! -t 0 && ! -t 1 ]] || exit 2
            cat "$guest/pairing"
            case "$(tail -1 "$guest/pairing")" in
              code\ *) exec sleep 4 ;;
              ready) exit 0 ;;
              *) exit 1 ;;
            esac
            ;;
          recover-desktop)
            if [[ -f "$guest/desktop-result" ]]; then cat "$guest/desktop-result"; else echo busy; fi
            ;;
          registration)
            [[ $# = 2 ]] || exit 2
            if [[ -e "$guest/unreachable" ]]; then echo connection_unconfirmed
            elif [[ -e "$guest/revoked" ]]; then echo pairing_revoked
            else echo paired; fi
            ;;
          renew)
            [[ $# = 4 && "$3" = --build && "$4" =~ ^[1-9][0-9]*$ ]] || exit 2
            if [[ ! -e "$guest/revoked" || -e "$guest/unreachable" ]]; then
              echo connection_unconfirmed
            elif [[ -e "$guest/Library/Application Support/AccessLint/ScreenReaderLab/desktop/desktop.lease" ]]; then
              echo busy
            else
              rm -f "$guest/service" "$guest/revoked" "$guest/paired"
              echo unpaired
            fi
            ;;
          sync)
            [[ "$3" = --build && "$4" =~ ^[1-9][0-9]*$ ]] || exit 2
            if [[ -f "$guest/sync-result" ]]; then
              cat "$guest/sync-result"
              exit
            fi
            if [[ -e "$guest/revoked" ]]; then echo pairing_revoked; exit; fi
            if [[ -f "$guest/slow-switch" ]]; then
              touch "$guest/switching"
              sleep 0.4
            fi
            echo "$1" > "$guest/service"
            rm -f "$guest/recovery"
            echo ready
            ;;
          wait)
            if [[ -e "$guest/revoked" ]]; then exit 77; fi
            if [[ -e "$guest/dns-unavailable" ]]; then exit 68; fi
            [[ -f "$guest/service" && "$(<"$guest/service")" = "$1" && ! -e "$guest/unreachable" ]]
            ;;
          stdio)
            [[ $# = 2 && ! -e "$HOME/broken-stdio" ]] || exit 1
            cat
            ;;
          *) exit 2 ;;
        esac
        ;;
      /usr/bin/true)
        if [[ -e "$HOME/slow-agent" ]]; then
          touch "$HOME/waiting"
          sleep 0.3
        fi
        for _ in {1..100}; do
          if [[ "$(<"$guest/state")" = running ]]; then exit 0; fi
          sleep 0.01
        done
        exit 1
        ;;
      /bin/bash)
        if [[ ${3:-} = -- ]]; then
          cat >/dev/null
          case "$4" in
            inspect)
              if [[ -e "$guest/recovery" ]]; then
                echo recover
              elif [[ ! -e "$guest/service" ]]; then
                if [[ -e "$guest/paired" ]]; then echo paused; else echo unpaired; fi
              elif [[ "$(<"$guest/service")" = "$5" ]]; then
                echo current
              else
                echo upgrade
              fi
              exit
              ;;
            require-paused) [[ ! -e "$guest/service" ]]; exit ;;
            start)
              [[ ! -e "$guest/service" && -x "$guest$5" ]] || exit 1
              echo "$5" > "$guest/service"
              exit 0
              ;;
            status) [[ -f "$guest/service" && "$(<"$guest/service")" = "$5" ]]; exit ;;
          esac
          [[ "$4" = /Users/admin/*/workers/"$5" ]] || exit 2
          if [[ -d "$guest$4" ]]; then
            [[ $# = 6 && -x "$guest$4/guest/voiceover-worker" ]]
            exit
          fi
          [[ "$7" = /tmp/accesslint-worker.fixture && "$8" = "$(shasum -a 256 "$guest/upload" | cut -d ' ' -f1)" ]] || exit 1
          mkdir -p "$guest$4/guest"
          touch "$guest$4/guest/voiceover-worker"
          chmod +x "$guest$4/guest/voiceover-worker"
          exit 0
        fi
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
        if [[ "$2" = -c ]]; then
          [[ "$4" = append && "$5" = /tmp/accesslint-worker.fixture ]] || exit 2
          cat >> "$guest/upload"
          exit 0
        fi
        HOME="$guest" /bin/sh -s -- "${4:-}"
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
