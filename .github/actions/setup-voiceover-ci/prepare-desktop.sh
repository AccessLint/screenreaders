set -euo pipefail

if (( $# )); then
  echo 'Usage: bash prepare-desktop.sh' >&2
  exit 2
fi

macos_version=$(/usr/bin/sw_vers -productVersion)
tcc_db="$HOME/Library/Application Support/com.apple.TCC/TCC.db"
if (( ${macos_version%%.*} >= 27 )); then
  protected_system=/private/var/containers/Data/ProtectedSystem
  tcc_db=$(sudo -n find "$protected_system" -mindepth 6 -maxdepth 6 -type f \
    -path '*/Data/Library/Application Support/com.apple.TCC/TCC.db')
  if [[ "$tcc_db" == *$'\n'* ]]; then
    if ! tcc_db=$(sudo -n lsof -a -u "$(id -u)" -c tccd -Fn |
      sed -n 's|^n\(/private/var/containers/Data/ProtectedSystem/.*/com\.apple\.TCC/TCC\.db\)$|\1|p' |
      sort -u); then
      tcc_db=
    fi
  fi
fi
if [[ -z "$tcc_db" || "$tcc_db" == *$'\n'* ]] || ! sudo -n test -f "$tcc_db"; then
  echo '::error::Could not locate the user TCC database on the macOS runner.'
  exit 1
fi

sudo -n /usr/bin/sqlite3 -bail -cmd '.timeout 5000' "$tcc_db" <<'SQL'
WITH clients(path) AS (
  VALUES ('/bin/bash'), ('/usr/bin/osascript'),
         ('/opt/hca/hosted-compute-agent'), ('/opt/hca/start_hca.sh'),
         ('/usr/local/opt/runner/provisioner/provisioner'), ('/usr/local/opt/runner/runprovisioner.sh')
), grants(service, target_type, target, flags) AS (
  VALUES ('kTCCServiceAccessibility', NULL, 'UNUSED', 0),
         ('kTCCServicePostEvent', NULL, 'UNUSED', 0),
         ('kTCCServiceAppleEvents', 0, 'com.apple.systemevents', NULL),
         ('kTCCServiceAppleEvents', 0, 'com.apple.VoiceOver', NULL)
)
INSERT INTO access (
  service, client, client_type, auth_value, auth_reason, auth_version,
  indirect_object_identifier_type, indirect_object_identifier, flags,
  last_modified, boot_uuid, last_reminded
)
SELECT service, path, 1, 2, 3, 1, target_type, target, flags,
       unixepoch(), 'UNUSED', unixepoch()
FROM clients CROSS JOIN grants
WHERE true
ON CONFLICT (service, client, client_type, indirect_object_identifier) DO UPDATE
  SET auth_value = excluded.auth_value, auth_reason = excluded.auth_reason,
      last_modified = excluded.last_modified
  WHERE access.auth_value <> excluded.auth_value;
SQL

/usr/bin/defaults write com.apple.HIToolbox AppleDictationAutoEnable -bool false
/usr/bin/defaults write com.apple.VoiceOver4/default SCREnableAppleScript -bool true
if [[ ! -e /private/var/db/Accessibility/.VoiceOverAppleScriptEnabled ]]; then
  printf a | sudo -n tee /private/var/db/Accessibility/.VoiceOverAppleScriptEnabled >/dev/null
fi
/usr/bin/defaults write com.apple.Safari WebKitTabToLinksPreferenceKey -bool true
/usr/bin/defaults write com.apple.Safari com.apple.Safari.ContentPageGroupIdentifier.WebKit2TabsToLinks -bool true

if ! /usr/bin/osascript >/dev/null <<'APPLESCRIPT'; then
with timeout of 5 seconds
    tell application id "com.apple.systemevents"
        set activeProcess to first application process whose frontmost is true
        get name of every window of activeProcess
    end tell
end timeout
APPLESCRIPT
  echo '::error::Grant the test runner Accessibility and Automation access to System Events on the macOS desktop.'
  exit 1
fi
