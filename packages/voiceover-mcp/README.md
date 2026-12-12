# VoiceOver MCP service

Run the AccessLint VoiceOver MCP worker over local stdio or hosted HTTPS in a logged-in account on a dedicated Apple silicon Mac or Tart VM. The service uses the SDK’s Apple Events backend to read VoiceOver announcements and move the cursor in a Safari WebDriver window. Its runtime requires macOS 27 or later, Node 22 or later, and the prebuilt observer from the release archive.

## Build the worker

On an Apple silicon build Mac with the macOS 27 SDK from Xcode or the standalone Command Line Tools, run from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run package:voiceover-mcp
```

This produces a development archive under `tmp/voiceover-mcp/`. Development builds use an ad hoc signature by default. The VM launches the prebuilt **AccessLint VoiceOver Observer** app through macOS Launch Services. This gives the observer its own Automation and Accessibility identity even when the parent process is the Tart guest agent.

## Build a release

On the release Mac, install the Developer ID Application certificate and private key in Keychain. Save your Apple notarization credentials once using the interactive prompt.

```sh
xcrun notarytool store-credentials accesslint-voiceover
```

Run `bun run release:voiceover-mcp` from the repository root. It signs the observer with the hardened runtime, Apple Events entitlement and secure timestamp, submits the app to Apple, staples the accepted ticket, and verifies the packaged copy. The release archive goes under `tmp/voiceover-mcp-release/`.

The build selects the only valid Developer ID Application identity. To choose among multiple identities, set `VOICEOVER_SIGNING_IDENTITY` to the full certificate name or SHA-1 fingerprint. Use `VOICEOVER_NOTARY_PROFILE` to select a different Keychain profile. Keep the observer’s bundle ID and designated requirement stable across updates. Switching from an ad hoc build may require fresh approval. [Apple code signing requirements](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements) · [Notarization](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

### GitHub Actions

Run [VoiceOver MCP service](../../.github/workflows/voiceover-mcp.yml) manually with **release** enabled to produce the `voiceover-mcp-darwin-arm64-release` artifact and checksum. Pull requests use development builds. [Publish VoiceOver SDK](../../.github/workflows/publish-voiceover.yml) always requires a notarized observer before staging the npm package.

Both release workflows use a temporary runner keychain and the following GitHub Actions secrets.

| Secret | Value |
| --- | --- |
| `VOICEOVER_CERTIFICATE_BASE64` | Base64-encoded Developer ID Application certificate and private key exported as a password-protected `.p12` |
| `VOICEOVER_CERTIFICATE_PASSWORD` | Password for the export |
| `VOICEOVER_NOTARY_KEY_BASE64` | Base64-encoded App Store Connect API private key (`.p8`) |
| `VOICEOVER_NOTARY_KEY_ID` | API key ID |
| `VOICEOVER_NOTARY_ISSUER` | Issuer UUID for a team API key. Leave unset for an individual key. |

## Use a local Tart VM from Codex or Claude Code

Install `accesslint/tap/voiceover-mcp` in the guest and enable Safari WebDriver. Turn on VoiceOver and enable **Allow VoiceOver to be controlled with AppleScript** in VoiceOver Utility inside the guest. Run the permission request from the host, allow **AccessLint VoiceOver Observer** to control VoiceOver, and enable the observer in **System Settings → Privacy & Security → Accessibility**. Run the command again to confirm both permissions.

```sh
tart exec my-voiceover-mac /opt/homebrew/bin/voiceover-mcp authorize
```

In the plugin's MCP configuration, use the following server entry. Codex portable plugins use `mcp.json`; Claude Code plugins use `.mcp.json`. Substitute the host's absolute path to Tart, your running VM name, and the exact HTTP or HTTPS fixture URL reachable from Safari in the guest. In this example `127.0.0.1` refers to the guest.

```json
{
  "mcpServers": {
    "voiceover": {
      "type": "stdio",
      "command": "/opt/homebrew/bin/tart",
      "args": [
        "exec", "-i", "my-voiceover-mac",
        "/opt/homebrew/bin/voiceover-mcp", "stdio",
        "--test-url", "http://127.0.0.1:8080/fixture"
      ]
    }
  }
}
```

Tart forwards the plugin's stdin and stdout over its guest agent connection. Use `-i` so requests reach the guest and leave terminal allocation off to preserve MCP framing. Diagnostic messages go to stderr. The process exposes the same open, command, status and close tools as the hosted service. Each connection owns its sessions. A second client receives `busy` while the desktop is leased. Closing stdin starts cleanup, and a desktop with unverified cleanup retains its lease marker. [Codex stdio configuration](https://developers.openai.com/plugins/deploy/desktop-only) · [Claude Code plugin MCP servers](https://code.claude.com/docs/en/mcp#plugin-provided-mcp-servers)

## Enroll an existing Mac directly

Install `accesslint/tap/voiceover-mcp` as the desktop user. Enable Safari WebDriver, turn on VoiceOver and its AppleScript control setting, and run the following commands in that account.

```sh
voiceover-mcp enroll
brew services start voiceover-mcp --file="$(brew --prefix)/etc/voiceover-mcp/homebrew.mxcl.voiceover-mcp.plist"
voiceover-mcp wait
```

For a standalone release, extract the verified archive, install Node 22 or later and cloudflared 2025.4.0 or later, then run `node packages/voiceover-mcp/lib/cli.js enroll` and `node packages/voiceover-mcp/lib/cli.js serve`. Set `VOICEOVER_CLOUDFLARED` to an absolute executable path when it is outside the launch environment's PATH. The service fetches only its own tunnel token on startup and supplies it to cloudflared through a private temporary file. [Cloudflare token file](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/#token-file)

After disconnecting this Mac in AccessLint, run `voiceover-mcp enroll --renew` to request a fresh approval link. Normal enrollment resumes with the saved credential. Restart the service after approval.

Use `voiceover-mcp doctor` to check the assignment and local VoiceOver permissions for the observer app. Stop the service before upgrading and verify cleanup of the active session.

## Publish the Homebrew formula

Host the versioned archive on a trusted HTTPS release URL. From the extracted archive, render the worker formula into the AccessLint tap using the checksum of those exact bytes.

```sh
node deploy/render-homebrew-formula.mjs "$RELEASE_URL" "$VERSION" "$ARCHIVE_SHA256" > Formula/voiceover-mcp.rb
```

## Use the hosted MCP

Clients connect to their AccessLint MCP endpoint. Open the approved URL with `voiceover_session_open`. The hosted connector checks the tunnel, reserves a Mac and returns a session ID. Use `voiceover_session_command` with that session ID and a unique command ID to read or move. Retry the same command ID after a lost reply. Call `voiceover_session_close` and poll `voiceover_session_status` for the cleanup receipt. The service preserves its desktop lease marker if cleanup is unverified.

Read receipts label the verified cursor text `cursor-text`. Move receipts label a changed sample `move-announcement` and return no speech when a changed announcement cannot be matched to the new cursor text. The backend verifies the Safari process, window, URL, and VoiceOver cursor location. The automation window retains its session title marker until it closes. VoiceOver starts out running and stays enabled at the end of a session.
