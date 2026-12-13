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
        export test_home="$HOME"
        function /usr/bin/open {
          local HOME=$test_home
          if [[ -e "$HOME/slow-launch" && ! -e "$guest/registered" ]]; then
            echo 'VoiceOver is not registered yet.' >&2
            exit 1
          fi
          [[ "$1 $2 $3" = "-n -g -a" && "$5" = --stdout && "$7 $8" = "--args --reply" ]] || exit 2
          [[ "$4" = '/opt/homebrew/opt/voiceover-mcp/libexec/packages/voiceover/native/darwin-arm64/AccessLint VoiceOver Observer.app' ]] || exit 2
          if [[ $# = 9 && "$9" = preflight ]]; then
            if [[ -e "$HOME/pending" && ! -e "$HOME/authorized" ]]; then
              echo '{"code":1,"output":"Pending"}'
            else
              echo '{"code":0,"output":""}'
            fi
          elif [[ $# = 9 && "$9" = preflight-preview ]]; then
            if [[ -e "$HOME/recording-pending" && ! -e "$HOME/recording-authorized" ]]; then
              echo '{"code":1,"output":"Pending"}'
            else
              echo '{"code":0,"output":""}'
            fi
          elif [[ $# != 8 ]]; then
            exit 2
          elif [[ -e "$HOME/scripting-off" && ! -e "$HOME/scripting-enabled" ]]; then
            echo '{"code":1,"output":"Scripting disabled"}'
          elif [[ -e "$HOME/invalid-observation" ]]; then
            echo '{"code":0,"output":""}'
          else
            printf '%s\n' '{"code":0,"output":"{\"phrase\":\"Private speech\",\"voiceOverCursor\":\"\",\"keyboardCursor\":\"\"}"}'
          fi > "$6"
        }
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
        { declare -f /usr/bin/open /usr/bin/defaults /bin/ps /bin/sync; cat; } | HOME="$guest" /bin/bash -s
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
          --help) echo 'voiceover-mcp authorize-preview' ;;
          authorize-preview) touch "$HOME/recording-authorized" ;;
          authorize)
            if [[ -e "$HOME/pending" ]]; then
              touch "$HOME/authorized"
              exit 1
            fi
            ;;
          stdio)
            [[ $# = 2 && ! -e "$HOME/old-worker" ]] || exit 1
            cat
            ;;
          enroll|wait) ;;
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
          com.apple.VoiceOverUtility) touch "$HOME/scripting-enabled" ;;
          *) exit 2 ;;
        esac
        ;;
      /usr/bin/defaults|/usr/bin/sudo) ;;
      *) exit 2 ;;
    esac
    ;;
  *) exit 2 ;;
esac
