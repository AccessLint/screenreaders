# Build Screen Reader Lab for OpenAI desktop

The desktop release uses one copy of Bun on Apple silicon. The launcher runs the host bridge locally. Only explicit setup transfers Bun and a local worker into the managed Tart guest. The existing VM and worker Homebrew releases are independent.

## Produce the runtime

Use the VoiceOver MCP service workflow on a clean revision with the release input enabled. The workflow verifies the notarized observer and emits `screen-reader-lab-runtime-darwin-arm64-release` with the runtime ZIP and its SHA-256. Download both files. The ZIP contains no plugin manifest. The [skills repository](https://github.com/AccessLint/skills/tree/main/desktop/screen-reader-lab) assembles the plugin.

For local testing, use the repository's pinned Bun on an Apple silicon Mac with the command line tools, Node 24 and Python 3.9 or newer. From the repository root run

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:voiceover-mcp
node packages/voiceover/scripts/build-observer.mjs
python3 packages/voiceover-mcp/scripts/package-desktop.py tmp/desktop --development
node packages/voiceover-mcp/scripts/check-desktop.mjs tmp/desktop/screen-reader-lab-runtime-darwin-arm64.zip
```

For a release omit `--development` and use the release workflow’s signed observer. The `--observer` option also accepts the path to an existing notarized app built from the same observer sources. The build checks the Bun executable, downloads pinned Tart and Bun notices, and derives JS notices from both build graphs. Change dependency versions and hashes together and review redistribution terms before publication.

## Verify upgrades

The archive check uses a temporary home, a simulated missing VM and a path containing spaces. It validates the worker handshake, discovery, annotations, widget, blocked URL and two setup failures on one connection. It never launches a VM.

In the final extracted plugin, run `./scripts/voiceover-vm setup` and `./scripts/voiceover-vm doctor`. The guest installer verifies the chunked transfer, signed binaries, payload hashes and MCP version before moving a private directory into place. Each version selects its own payload digest. Repeating setup verifies the installed payload. Commands share the same desktop locks and VM identity as Homebrew. Keep earlier directories for rollback.

Test a Mac without developer tools installed and an existing VM. Confirm guest-only permissions, preview, forwarding, the bundled reading list page, a rotor selection, synthetic input and verified cleanup. Stop if a browser prompt has focus. Reconnect after changing versions. Restore the previous ZIP and repeat its setup after verified cleanup to roll back.
