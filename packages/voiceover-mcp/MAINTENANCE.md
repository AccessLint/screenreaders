# VoiceOver MCP maintenance

For installation and a first session, see the [VoiceOver MCP README](README.md).

## Call the MCP tools directly

1. Call `voiceover_session_open` with `{"url":"https://example.com/"}`, substituting your page. Save the returned `sessionId`. Local sessions accept any HTTP or HTTPS URL without embedded credentials. For a managed Mac, call `voiceover_workers_list` with `{}` and pass the chosen string ID in `{"workerId":"42","url":"https://example.com/"}`. Omit the ID to use the default or the automatic pool. Check `workerId` and `workerName` on the opened session. Subsequent calls use only the session ID to identify the Mac.
2. Call `voiceover_session_command` with `sessionId`, a new `commandId`, and a `command`. Reuse a command ID only to retry the same command.
   - `{"kind":"read"}` reads the current item.
   - `{"kind":"move","direction":"forward"}` moves to the next item.
   - When the opened session lists `rotor`, send `{"kind":"rotor","action":"open"}` from a web item. Check for `rotorOpen: true`. Use `next-list` or `previous-list` to change lists, then `next-item` or `previous-item` to browse. Use `select` to jump or `cancel` to dismiss. Each step takes a new command ID. Read the destination after `rotorOpen` becomes false.
   - When the opened session lists `act`, `{"kind":"act","action":"vo-activate"}` asks VoiceOver to perform the current web item's default action.
   - To enter text, activate the field, then send `{"kind":"act","action":"type-test-text","text":"Ada"}` with a new command ID. Safari WebDriver types at the selection in the focused editable field. It preserves existing text outside the selection. Use 1–1,024 printable ASCII characters of synthetic data. Text entry excludes password fields and fields inside iframes. Text can appear in cursor and speech results.
3. Call `voiceover_session_close` with `sessionId`. Poll `voiceover_session_status` with the same ID until the phase is `closed` and check that `cleanup.status` is `verified`.

If a worker exits unexpectedly, the next open checks the previous reservation and the SDK cleanup journal. A live worker returns `busy`. After a reboot, the SDK can recover a pending Safari session once Safari and WebDriver have exited and VoiceOver cleanup is verified.

If the worker returns `cleanup-required`, inspect the journal in the guest account. For a Homebrew installation, run the following command inside the guest.

```sh
/opt/homebrew/opt/node@24/bin/node /opt/homebrew/opt/voiceover-mcp/libexec/packages/voiceover/lib/diagnostics.js status
```

Keep the files in place while cleanup is unverified. A legacy reservation without an owner PID requires evidence of a reboot before automatic recovery.

### Interpret VoiceOver output

The [native observer](../voiceover/native/ObserveVoiceOver.swift) sends separate Apple Events to VoiceOver for each property. The [runner](../voiceover/src/apple-events-runner.ts) matches the phrase to the cursor text while preserving VoiceOver's word order.

| Response field | VoiceOver scripting property | Example |
| --- | --- | --- |
| `cursorText` | `text under cursor of vo cursor` | `AccessLint visited link` |
| `lastPhrase` | `content of last phrase` | `visited link AccessLint` |

On a read, `speech` is the cursor text (`source: "cursor-text"`). A matching `lastPhrase` may have been spoken earlier. On a move, `speech` is the fresh matching phrase (`source: "move-announcement"`). If the cursor changes without a matching new phrase, `cursorText` still identifies the item and both `speech` and `lastPhrase` are `null`. A missing match does not establish that VoiceOver was silent.

An action returns `outcome: "observed"` after the worker samples the cursor. With `source: "action-sample"`, `speech` and `lastPhrase` contain a changed phrase or `null`. The phrase can reflect earlier activity. Read the control again to check the result. A dispatch of `sent` confirms delivery only. Never repeat a possibly delivered action with a fresh ID.

Local sessions allow navigation within the starting registrable domain, including sibling subdomains. The worker blocks external links and form submissions. A server redirect can reach another domain before the worker detects it and returns to the previous page. The command reports `blocked` without a destination sample. Continue with a new command in the same session. Hosted sessions allow navigation between [approved domains](README.md#choose-a-mac-and-approved-websites). A hosted page approved only by its exact URL and a local `--test-url` session close if Safari leaves the page.

While the rotor is open, `cursorText` can still identify the page item. Use `lastPhrase` to follow the menu and treat a null phrase as inconclusive. The [observer](../voiceover/native/VoiceOverRotor.swift) uses Control-Option-U and checks the system menu window before sending each navigation key. macOS 27.2 draws this menu in AccessibilityVisualsAgent at window layer 2999. Verify that identity and the default keyboard shortcut when testing new macOS versions.

## Manage a local VM

The local launcher and the hosted connector expose the same MCP Apps resource at `ui://voiceover/session-v2.html`. The source is `deploy/session.html`. When changing the widget, copy that file into the AccessLint connector at `apps/mcp/voiceover-session.html`. Both servers ship the widget locally so the worker only supplies session data. Update the resource URI on both servers when changing the widget protocol.

The guest owns the preview. The widget calls `voiceover_session_preview` with a session ID and an `enabled` flag. It calls `voiceover_session_view` for each refresh. Both tools are app-only and return the frame and transcript in `_meta`. The guest checks session ownership, the original Safari page, and the foreground window. It includes the marked Safari window and VoiceOver overlays within that window. No host capture helper is required.

When `accesslint-voiceover-local` exists, `voiceover-vm doctor` and `voiceover-vm setup` both check it directly. Neither needs a template or its readiness files. If you explicitly need a separate template for resets or hosted clones, use `voiceover-vm setup --template`.

For a first installation without a working VM, run `voiceover-vm setup` in an interactive terminal. It skips VoiceOver Quick Start when launching VoiceOver and waits up to five minutes for approvals in the guest. If you denied a prompt, check **System Settings → Privacy & Security → Automation** for the observer’s access to VoiceOver, then review the [remaining guest permissions](README.md#grant-permissions-in-the-vm). Retry setup to resume the same template.

With noninteractive input, setup checks existing grants without requesting new ones. A missing permission or failed VoiceOver read leaves the template unavailable for cloning. The read stays in the guest and does not open Safari. Setup skips an already prepared, stopped template once Screen Recording has been approved. The permission prompt runs in the template guest. For an existing guest with the updated worker, run `/opt/homebrew/bin/voiceover-mcp authorize-preview` inside the guest and approve the observer in **Screen & System Audio Recording**. Use `voiceover-vm update` to refresh the worker and repeat the checks.

| Host command | Effect |
| --- | --- |
| `voiceover-vm mcp` | Answer tool discovery on the host. Start or reuse the VM when a client opens a session. |
| `voiceover-vm start` | Start the working VM in advance if the first tool call has a short timeout. |
| `voiceover-vm forward PORT` | Forward the guest’s `127.0.0.1:PORT` to the same port on your Mac's `localhost` until you press Ctrl-C. |
| `voiceover-vm doctor` | Start the managed VM, check stdio and request missing observer permissions. Only a missing working VM needs a ready template to clone. |
| `voiceover-vm stop` | Stop the working VM after closing the session. A pending lease blocks shutdown. |
| `voiceover-vm update` | Update the template's worker through Homebrew and check permissions again. Existing clones and the macOS image stay unchanged. |
| `voiceover-vm reset` | Keep the old working VM under a timestamped backup name and start a fresh clone. Backups consume disk space and may contain test data. |

On macOS 27.2, Tart can restart the guest with a regular Safari process even when **Reopen windows when logging back in** is off. WebDriver then times out. Before stopping the template or working VM, `voiceover-vm` 0.5.2 and later verify that the guest user's `TALBlockSavingAndLaunch` preference is saved. This disables app restoration at login for that guest. The preference is undocumented and may change in later macOS versions.

For an existing clone, upgrade with `brew upgrade accesslint/tap/voiceover-vm`. After verified cleanup, run `voiceover-vm stop` and `voiceover-vm doctor` to apply the change. If doctor or MCP reports that Safari is already open, quit Safari with Command-Q inside the working VM and reconnect. Leave any unverified desktop lease in place.

The CLI manages `accesslint-voiceover-template` and `accesslint-voiceover-local`. It checks the recorded Tart MAC addresses before reusing these names. If you keep a template, leave it stopped between updates. Use `voiceover-vm --from-template my-hosted-mac` to make a **new** hosted clone with a separate enrollment. If interrupted after cloning, resume with `voiceover-vm my-hosted-mac`.

If a VM name matches a CLI command such as `reset`, rename it with `tart rename OLD_NAME NEW_NAME` before using that command.

Screen Reader Lab passes the requested URL to the worker when opening each session. Wait for verified cleanup before opening another page. A local client can request pages on private networks reachable from the guest. To restrict the connection to a single URL, use the direct stdio configuration below.

## Forward a development server

Use `voiceover-vm forward 3000` on the host after template setup. The command checks the working VM’s identity and local-only status, looks up its address through the Tart guest agent, and runs [SSH remote forwarding](https://man.openbsd.org/ssh.1#R) in the foreground. MCP still uses stdio. Only the guest’s loopback interface listens for forwarded requests. Any process in that VM can use the port while the command runs.

- SSH uses the guest’s `admin` account and a host key alias tied to the clone’s MAC address. It skips custom SSH configuration. If prompted, verify the fingerprint against the corresponding public host key inside the VM, then authenticate with the guest password or an authorized SSH key.
- If SSH cannot connect, check that Remote Login is enabled in the working VM. If it cannot bind the requested port, check for another listener inside the guest or a port that requires elevated privileges.
- Run one command per port. If Safari cannot load the page, confirm the app is running on the Mac and accepts `127.0.0.1` as a host. Use the original URL scheme and path. After a VM restart, run the forward command again.

## Configure a named local guest

On the host Mac, create a separate VM for local use.

```sh
brew install accesslint/tap/voiceover-vm
voiceover-vm --local voiceover-local
```

In the VM, turn on VoiceOver and enable **Allow VoiceOver to be controlled with AppleScript** in VoiceOver Utility. Run this command on the host, grant **AccessLint VoiceOver Observer** Accessibility and Automation access in the VM, then repeat the command to confirm.

```sh
tart exec voiceover-local /opt/homebrew/bin/voiceover-mcp authorize
```

To connect directly, register the server with your client. Substitute your VM name and make sure `tart` is on the client’s PATH. Inside the VM, `localhost` refers to the VM itself.

```json
{
  "mcpServers": {
    "voiceover": {
      "type": "stdio",
      "command": "tart",
      "args": [
        "exec", "-i", "voiceover-local",
        "/opt/homebrew/bin/voiceover-mcp", "stdio"
      ]
    }
  }
}
```

To restrict a direct stdio connection to one exact page, append `"--test-url", "https://example.com/"` to the arguments. Omit both entries to choose a URL per session.

## Check a hosted VM

If the tunnel check times out, run `tart exec accesslint-voiceover /opt/homebrew/bin/voiceover-mcp doctor` with your VM name. If the permissions and assignment pass, allow time for DNS to refresh, then retry `tart exec accesslint-voiceover /opt/homebrew/bin/voiceover-mcp wait`.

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

Run either release workflow from `main`. Review the commit and approve the `voiceover-signing` job in GitHub Actions. Both releases use the same [signing workflow](../../.github/workflows/sign-voiceover-observer.yml). It creates a temporary keychain on a macOS runner and passes the notarized app bundle to packaging. Pull requests and development builds use an ad hoc signature and skip the signing job.

Store the following secrets in the [voiceover-signing environment](https://github.com/AccessLint/screenreaders/settings/environments). Restrict the environment to the `main` branch and require release approval. Use a dedicated App Store Connect team API key for notarization.

| Secret | Value |
| --- | --- |
| `VOICEOVER_CERTIFICATE_BASE64` | Base64-encoded Developer ID Application certificate and private key exported as a password-protected `.p12` |
| `VOICEOVER_CERTIFICATE_PASSWORD` | Password for the export |
| `VOICEOVER_NOTARY_KEY_BASE64` | Base64-encoded App Store Connect API private key (`.p8`) |
| `VOICEOVER_NOTARY_KEY_ID` | API key ID |
| `VOICEOVER_NOTARY_ISSUER` | Issuer UUID shown under Team Keys in App Store Connect. |

## Publish the Homebrew formulae

The host CLI and guest worker can ship separately. Use the built release archive for `voiceover-vm` so Homebrew can install the bundled Node.js launcher in `packages/voiceover-mcp/lib/tart-mcp.cjs`. Set `TAP` to the path of your [tap checkout](https://github.com/AccessLint/homebrew-tap). For each release, set `FORMULA` to `voiceover-vm` or `voiceover-mcp`, then set `RELEASE_URL`, `VERSION`, and `ARCHIVE_SHA256` for that artifact. Run from the repository root.

```sh
node packages/voiceover-mcp/deploy/render-homebrew-formula.mjs \
  "$RELEASE_URL" "$VERSION" "$ARCHIVE_SHA256" "$FORMULA" > "$TAP/Formula/$FORMULA.rb"
```

## Test a development build in Tart

For staging, pass the Rails HTTPS origin as the second argument to `voiceover-vm`. To try a PR build before publishing a tap, install Tart on the host and point the provisioner at the built archive. The script verifies the transfer and installs the worker through a development tap inside the guest.

```sh
brew install openai/tools/tart
VOICEOVER_MCP_ARCHIVE="$PWD/tmp/voiceover-mcp/voiceover-mcp-0.3.0-darwin-arm64.tgz" \
  packages/voiceover-mcp/deploy/provision-tart.sh my-voiceover-mac https://accesslint-app-staging.herokuapp.com
```

When using a GitHub Actions artifact, extract the artifact zip and point `VOICEOVER_MCP_ARCHIVE` at its checked tarball.

## Reuse an approved local guest

Prepare a dedicated, private VM using `voiceover-vm --local vo-template` and follow the [manual guest instructions](#configure-a-named-local-guest) with that VM name. Verify a session, close it, and wait for verified cleanup. Shut down the template before cloning it. A clone copies the entire guest account, so use a clean template without enrollment credentials, browser sign-ins, or private test data.

```sh
tart stop vo-template
tart clone vo-template my-voiceover-mac
tart run my-voiceover-mac
```

After guest login, run `tart exec my-voiceover-mac /opt/homebrew/bin/voiceover-mcp authorize` in another host terminal. Keep the same observer build and guest account. If macOS requests approval again, confirm the observer’s permissions in the clone. Configure the plugin with the clone’s name.

## Renew a hosted enrollment

After disconnecting a VM in AccessLint, run `voiceover-vm --renew accesslint-voiceover` with its name. The guest checks its saved enrollment first. When Rails rejects it, the guest creates a fresh credential for the same Rails origin. Approve the new link in your browser. The host restarts the service and waits for the new tunnel. To resume an interrupted approval, rerun the command without `--renew`.

For a dedicated Mac, disconnect it in AccessLint and run `voiceover-mcp enroll --renew` to request a fresh approval link. Normal enrollment resumes with the saved credential. Restart the service after approval.

Use `voiceover-mcp doctor` to check the assignment and local VoiceOver permissions for the observer app. Stop the service before upgrading and verify cleanup of the active session.

## Run a standalone release

For a standalone release, extract the verified archive, install Node 22 or later and cloudflared 2025.4.0 or later, then run `node packages/voiceover-mcp/lib/cli.js enroll` and `node packages/voiceover-mcp/lib/cli.js serve`. Set `VOICEOVER_CLOUDFLARED` to an absolute executable path when it is outside the launch environment's PATH. The service fetches only its own tunnel token on startup and supplies it to cloudflared through a private temporary file. [Cloudflare token file](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/#token-file)
