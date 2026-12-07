#!/bin/bash
set -euo pipefail

source_dir=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$source_dir/../../.." && pwd)
destination=${1:-"$repo/tmp/voiceover-companion"}
node_version=24.23.0
node_sha256=4826b81554389e505b393282725544a0dbf3604701d6a1f3701810632200c017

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

node_release="node-v$node_version-darwin-arm64"
node_archive="$staging/$node_release.tar.xz"
/usr/bin/curl --fail --silent --show-error --location --retry 3 \
    "https://nodejs.org/dist/v$node_version/$node_release.tar.xz" --output "$node_archive"
printf '%s  %s\n' "$node_sha256" "$node_archive" | /usr/bin/shasum -a 256 --check >&2
/usr/bin/tar -xf "$node_archive" -C "$staging" "$node_release/bin/node" "$node_release/LICENSE"
cp "$staging/$node_release/bin/node" "$contents/MacOS/"
cp "$staging/$node_release/LICENSE" "$contents/Resources/node.LICENSE"

swift_flags=(-target arm64-apple-macos27 -framework AppKit)
if [[ "${ACCESSLINT_VOICEOVER_SMOKE_BUILD:-}" == 1 ]]; then
    swift_flags+=(-D VOICEOVER_COMPANION_SMOKE)
fi
if [[ "${ACCESSLINT_VOICEOVER_CONNECT_PILOT_BUILD:-}" == 1 ]]; then
    swift_flags+=(-D VOICEOVER_CONNECT_PILOT)
fi
/usr/bin/xcrun swiftc "${swift_flags[@]}" \
    "$source_dir/main.swift" "$source_dir/CompanionSettingsWindow.swift" \
    -o "$contents/MacOS/VoiceOverCompanion"
/usr/bin/xcrun swiftc -target arm64-apple-macos27 \
    "$source_dir/mcp-launcher.swift" -o "$contents/MacOS/voiceover-mcp"

(
    cd "$repo"
    bun run build:voiceover-engine >&2
    npm pack --silent --ignore-scripts --workspace @accesslint/voiceover-protocol \
        --workspace @accesslint/voiceover-engine --pack-destination "$staging" > /dev/null
    bun run --filter @accesslint/voiceover-mcp build >&2
)
dependencies="$staging/dependencies"
npm install --prefix "$dependencies" --ignore-scripts --no-audit --no-fund --no-package-lock \
    "$staging"/*.tgz > /dev/null
rm -f "$dependencies/node_modules/.package-lock.json"
/usr/bin/ditto "$dependencies/node_modules" "$contents/Resources/node_modules"
scope="$contents/Resources/node_modules/@accesslint"
if [[ ! -f "$scope/voiceover-engine/lib/companion-worker.js" ||
      ! -f "$scope/voiceover-engine/native/VoiceOverRunner.xcodeproj/project.pbxproj" ||
      ! -f "$scope/voiceover-protocol/lib/index.js" ]]; then
    printf 'Bundled VoiceOver engine is missing the companion worker, native runner project, or protocol.\n' >&2
    exit 1
fi
cp "$repo/packages/voiceover-mcp/lib/voiceover-mcp.cjs" "$contents/Resources/"
cp "$repo/packages/voiceover-mcp/lib/voiceover-mcp-ssh.cjs" "$contents/Resources/"
if [[ "${ACCESSLINT_VOICEOVER_CONNECT_PILOT_BUILD:-}" == 1 ]]; then
    cp "$repo/packages/voiceover-mcp/lib/connected-worker.cjs" "$contents/Resources/"
fi
cp "$repo/packages/voiceover-mcp/LICENSE" "$contents/Resources/voiceover-mcp.LICENSE"
cp "$repo/packages/voiceover-mcp/THIRD-PARTY-NOTICES.txt" "$contents/Resources/"
/usr/bin/codesign --force --sign - "$contents/MacOS/voiceover-mcp"
/usr/bin/codesign --force --sign - "$bundle"
/usr/bin/ditto "$bundle" "$output"
printf '%s\n' "$output"
