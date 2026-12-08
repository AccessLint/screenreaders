# VoiceOver Companion MCP

VoiceOver Companion serves hosted MCP through the AccessLint connector. Sessions require a logged-in Apple silicon Mac with macOS 27 or later, Xcode 27 or later, and Safari WebDriver. [Setup requirements](../voiceover/README.md#requirements)

## Connect a Mac to AccessLint

Hosted MCP runs in VoiceOver Companion. An enrolled Mac listens on loopback and exposes one configured Safari test URL through the AccessLint connector.

Configure the Mac before starting the companion.

1. Set `ACCESSLINT_VOICEOVER_EMBEDDED_MCP_URL` for the companion process to the canonical public HTTPS URL ending in `/mcp`. Set `ACCESSLINT_VOICEOVER_EMBEDDED_MCP_PORT` if the Mac uses a loopback port other than `18443`.
2. Route that HTTPS URL to the loopback listener and preserve the public `Host` header. The listener authenticates requests with short-lived AccessLint connector tokens bound to this worker, workspace, and user.
3. In Companion Settings, choose **Connect a Mac** and enter the copied code in AccessLint Settings. Select the workspace and the exact Safari test URL. Set the Rails app’s `ACCESSLINT_VOICEOVER_EMBEDDED_WORKER_ID` to the enrolled worker’s ID, and set the connector’s `MCP_VOICEOVER_EMBEDDED_URL` to the same HTTPS URL.

Before replacing a polling or SSH deployment, enroll its replacement and route the connector to the embedded endpoint. Check that the previous desktop is idle and that its cleanup has completed. Disconnect the old worker after the connector uses the replacement.

Hosted sessions close after 45 seconds without a navigation command or after five minutes. If cleanup cannot be verified, the `embedded-gateway/desktop.lease` marker remains under the companion’s Application Support directory. Verify desktop recovery before removing that marker.

## Run a VoiceOver session

Connect your MCP client to AccessLint and select the workspace that owns the enrolled Mac. Use the exact test URL configured for that Mac.

1. Call `voiceover_session_open` with the test URL to open a Safari automation window.
2. Pass the returned `sessionId` and a new `commandId` to `voiceover_session_command`. Use `{"kind":"read"}` to read the current item or `{"kind":"move","direction":"forward"}` to move the cursor. Reuse the original command ID to retrieve the receipt for a lost reply.
3. Call `voiceover_session_close` when finished. If it reports `closing`, use `voiceover_session_status` until it returns a cleanup receipt.

Keep the test window in the foreground. The companion begins cleanup if the window loses focus and restores VoiceOver to its initial state.

## Develop and build

Run from the repository root with the repository’s version of Bun.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:voiceover
bun run --filter @accesslint/voiceover-mcp check
bash packages/voiceover-engine/companion/build.sh
```
