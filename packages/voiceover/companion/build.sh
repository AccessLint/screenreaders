#!/bin/bash
set -euo pipefail

source_dir=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$source_dir/../../.." && pwd)
destination=${1:-"$repo/tmp/voiceover-companion"}
node_path=${ACCESSLINT_VOICEOVER_NODE:-$(command -v node)}
node_path=$("$node_path" -p 'require("node:fs").realpathSync(process.execPath)')

if ! "$node_path" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
    printf '%s\n' 'The VoiceOver companion requires Node.js 22 or newer.' >&2
    exit 1
fi

mkdir -p "$destination"
destination=$(cd "$destination" && pwd)
app_name='VoiceOver Companion.app'
output="$destination/$app_name"
if [[ -e "$output" ]]; then
    printf 'Bundle already exists at %s\n' "$output" >&2
    exit 1
fi

staging=$(mktemp -d -t accesslint-companion)
trap 'rm -rf -- "$staging"' EXIT
bundle="$staging/$app_name"
contents="$bundle/Contents"
mkdir -p "$contents/Resources" "$contents/MacOS"
cp "$source_dir/Info.plist" "$contents/Info.plist"
cp "$source_dir/AccessLintMenuBar.svg" "$contents/Resources/"
/usr/bin/plutil -insert AccessLintNode -string "$node_path" "$contents/Info.plist"
swift_flags=(-target arm64-apple-macos27 -framework AppKit)
if [[ "${ACCESSLINT_VOICEOVER_SMOKE_BUILD:-}" == 1 ]]; then
    swift_flags+=(-D VOICEOVER_COMPANION_SMOKE)
fi
/usr/bin/xcrun swiftc "${swift_flags[@]}" \
    "$source_dir/main.swift" "$source_dir/CompanionSettingsWindow.swift" \
    -o "$contents/MacOS/VoiceOverCompanion"
/usr/bin/xcrun swiftc -target arm64-apple-macos27 \
    "$source_dir/mcp-launcher.swift" -o "$contents/MacOS/voiceover-mcp"

(
    cd "$repo"
    npm pack --silent --workspace @accesslint/voiceover --pack-destination "$staging" > /dev/null
    bun run --filter @accesslint/voiceover-mcp build >&2
)
npm install --prefix "$contents/Resources" --ignore-scripts --no-audit --no-fund "$staging"/*.tgz > /dev/null
cp "$repo/packages/voiceover-mcp/lib/voiceover-mcp.cjs" "$contents/Resources/"
cp "$repo/packages/voiceover-mcp/LICENSE" "$contents/Resources/voiceover-mcp.LICENSE"
cp "$repo/packages/voiceover-mcp/THIRD-PARTY-NOTICES.txt" "$contents/Resources/"
/usr/bin/codesign --force --sign - "$contents/MacOS/voiceover-mcp"
/usr/bin/codesign --force --sign - "$bundle"
/usr/bin/ditto "$bundle" "$output"
printf '%s\n' "$output"
