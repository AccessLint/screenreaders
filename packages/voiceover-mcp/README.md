# VoiceOver MCP service

Run the AccessLint VoiceOver MCP worker over local stdio or hosted HTTPS in a logged-in account on a dedicated Apple silicon Mac or Tart VM. The service uses the SDK’s Apple Events backend to read VoiceOver announcements and move the cursor in a Safari WebDriver window. Its runtime requires macOS 27 or later, Node 22 or later, and the prebuilt observer from the release archive.

When installing the worker, `voiceover-vm` turns off **Reopen windows when logging in** for the guest user. This keeps macOS from restoring a regular Safari window before WebDriver starts. If a regular Safari window is already open in the guest, quit Safari before starting a session.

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

On an Apple silicon Mac that supports a macOS 27 guest, use the 0.2.0 or later host CLI with the signed worker. Install the CLI and prepare a template once.

```sh
brew install accesslint/tap/voiceover-vm
voiceover-vm setup
```

Setup clones a pinned Cirrus Labs image, installs the Homebrew worker, and enables Safari WebDriver. In the template window, turn on VoiceOver. In VoiceOver Utility → General enable **Allow VoiceOver to be controlled with AppleScript**. Return to the terminal and press Return when prompted. Approve Automation for VoiceOver and Accessibility for **AccessLint VoiceOver Observer**. On macOS 27.2, the guest labels Accessibility **Device Control and Data Access**. Rerun setup to resume an interrupted approval.

Setup stops the approved template and keeps it on this Mac. Keep it free of sign-ins, private fixtures, and credentials. The CLI checks for worker enrollment, the hosted LaunchAgent and a desktop lease before sealing. It cannot detect unrelated accounts or files you added manually.

### Choose the local page

The local test URL starts unset. Choose one exact page reachable from Safari in the guest. Replace the example URL before running these commands.

```sh
voiceover-vm configure 'https://staging.example.com/checkout'
voiceover-vm doctor
```

The host stores the URL in a private file at `~/Library/Application Support/AccessLint/VoiceOverVM/url`. Keep secrets out of the URL. The guest treats `localhost` as its own loopback interface. Change the URL with `configure` or remove it with `voiceover-vm configure --clear`, then reconnect the plugin. Existing connections keep their original URL. Hosted enrollment has a separate URL.

Install **VoiceOver in Tart** from the [AccessLint marketplace](https://github.com/AccessLint/skills/tree/main/plugins/voiceover-tart) in Codex or Claude Code. Give the agent the exact URL, ask it to read the cursor and move forward, and request a cleanup receipt. Both plugins use `/opt/homebrew/bin/voiceover-vm mcp`. This starts or reuses a working clone and runs the guest worker over stdio. It never enrolls the clone or starts a tunnel.

| Host command | Effect |
| --- | --- |
| `voiceover-vm start` | Start the working VM before connecting a client with a short startup timeout. |
| `voiceover-vm doctor` | Show the template version and base, check the URL, start the clone and request any missing observer permissions. |
| `voiceover-vm stop` | Stop the working VM after closing the session. A pending lease blocks shutdown. |
| `voiceover-vm update` | Update the template's worker through Homebrew and check permissions again. Existing clones and the macOS image stay unchanged. |
| `voiceover-vm reset` | Keep the old working VM under a timestamped backup name and start a fresh clone. Backups consume disk space and may contain test data. |

The CLI manages `accesslint-voiceover-template` and `accesslint-voiceover-local`. It checks the recorded Tart MAC addresses before reusing these names. Keep the template stopped between updates. Use `voiceover-vm --from-template my-hosted-mac` to make a **new** hosted clone with a separate enrollment. If interrupted after cloning, resume with `voiceover-vm my-hosted-mac`.

### Use a named local guest directly

To manage your own VM and MCP configuration, use the original local mode.

```sh
brew install accesslint/tap/voiceover-vm
voiceover-vm --local my-voiceover-mac
```

Turn on VoiceOver, enable AppleScript control and grant the same observer permissions described above. Run the following command from the host to request the permissions, then repeat it to confirm both grants.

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

## Provision a VM from the host Mac

To provision a hosted worker directly from a fresh image, run these commands on an Apple silicon Mac that supports the macOS 27 guest.

```sh
brew install accesslint/tap/voiceover-vm
voiceover-vm my-voiceover-mac
```

The host command clones the Cirrus Labs Golden Gate base image on first use, starts the VM with a desktop window, and waits for the guest agent. In the guest it installs the worker, enables Safari WebDriver, runs enrollment, starts the Aqua LaunchAgent, and checks that the assigned tunnel serves this worker’s MCP resource metadata. Repeating the command reuses the named VM and its enrollment. Use a second name to provision another VM. Keep the VM running while using the hosted MCP. Stop it with `tart stop my-voiceover-mac` after closing its session. [Tart quick start](https://tart.run/quick-start/) · [Base images](https://github.com/cirruslabs/macos-image-templates) · [Guest agent](https://github.com/openai/tart-guest-agent)

In an interactive host terminal, the installer opens the approval link in your browser. You can also follow the printed link. Sign in to AccessLint, select the workspace, enter a name and the exact Safari test URL, and approve. Rails provisions the tunnel and returns its assigned HTTPS endpoint to the guest. The enrollment credential lives under the guest user's `~/Library/Application Support/AccessLint/VoiceOverMCP`. Enroll each VM after cloning.

If you disconnected the VM in AccessLint, run `voiceover-vm --renew my-voiceover-mac`. The guest checks its saved enrollment first. When Rails rejects it, the guest creates a fresh credential for the same Rails origin. Approve the new link in your browser. The host restarts the service and waits for the new tunnel. To resume an interrupted approval, rerun the command without `--renew`.

In the guest, turn on VoiceOver and enable **Allow VoiceOver to be controlled with AppleScript** in VoiceOver Utility. Approve Accessibility and VoiceOver Automation for **AccessLint VoiceOver Observer** when macOS prompts. A running launchd job can still be waiting for approval. The host command waits up to three minutes for the tunnel. The hosted connector separately verifies a signed MCP tools request before opening a session. [VoiceOver Utility settings](https://support.apple.com/guide/voiceover/cpvougen/mac)

If the tunnel check times out, run `tart exec my-voiceover-mac /opt/homebrew/bin/voiceover-mcp doctor`. If the permissions and assignment pass, allow time for the guest's DNS cache to refresh and retry `tart exec my-voiceover-mac /opt/homebrew/bin/voiceover-mcp wait`. The existing enrollment remains valid.

For staging, pass the Rails HTTPS origin as the second argument to `voiceover-vm`. To try a PR build before publishing a tap, install Tart on the host and point the provisioner at the built archive. The script verifies the transfer and installs the worker through a development tap inside the guest.

```sh
brew install openai/tools/tart
VOICEOVER_MCP_ARCHIVE="$PWD/tmp/voiceover-mcp/voiceover-mcp-0.1.0-darwin-arm64.tgz" \
  packages/voiceover-mcp/deploy/provision-tart.sh my-voiceover-mac https://accesslint-app-staging.herokuapp.com
```

Use a Rails deployment running the managed enrollment changes. When using a GitHub Actions artifact, extract the artifact zip and point `VOICEOVER_MCP_ARCHIVE` at its checked tarball.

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

## Publish the Homebrew formulae

Host the versioned archive on a trusted HTTPS release URL. Render both formulae into the AccessLint tap using the checksum of those exact bytes.

```sh
for formula in voiceover-vm voiceover-mcp; do
  node deploy/render-homebrew-formula.mjs "$RELEASE_URL" "$VERSION" "$ARCHIVE_SHA256" "$formula" > "Formula/$formula.rb"
done
```

## Use the hosted MCP

Clients connect to their AccessLint MCP endpoint. Open the approved URL with `voiceover_session_open`. The hosted connector checks the tunnel, reserves a Mac and returns a session ID. Use `voiceover_session_command` with that session ID and a unique command ID to read or move. Retry the same command ID after a lost reply. Call `voiceover_session_close` and poll `voiceover_session_status` for the cleanup receipt. The service preserves its desktop lease marker if cleanup is unverified.

Read receipts label the verified cursor text `cursor-text`. Move receipts label a changed sample `move-announcement` and return no speech when a changed announcement cannot be matched to the new cursor text. The backend verifies the Safari process, window, URL, and VoiceOver cursor location. The automation window retains its session title marker until it closes. VoiceOver starts out running and stays enabled at the end of a session.
