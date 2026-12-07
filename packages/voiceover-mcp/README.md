# VoiceOver Companion MCP

VoiceOver Companion provides MCP tools over standard input and output. Sessions require the app running on a logged-in Apple silicon Mac with macOS 27 or later and Xcode 27 or later. The app includes Node.js for its bundled MCP launcher. URL targets also require Safari WebDriver. [SDK requirements](../voiceover/README.md#requirements)

## Connect to VoiceOver Companion

In the app, choose **Settings… → Copy Codex Setup** and run the copied command on the test Mac. For another stdio MCP client, use the app's `Contents/MacOS/voiceover-mcp` executable as the server command.

When the client first opens a session, choose **Allow MCP Access** in the menu bar. [Bundled MCP setup](../voiceover/README.md#connect-the-bundled-mcp-server)

## Connect a Mac to AccessLint

Hosted MCP runs in VoiceOver Companion. An enrolled Mac listens on loopback and exposes one configured Safari test URL through the AccessLint connector. Hosted sessions support speech and cursor movement. The local launcher also supports foreground apps, observations, and rotor actions.

Configure the Mac before starting the companion.

1. Set `ACCESSLINT_VOICEOVER_EMBEDDED_MCP_URL` for the companion process to the canonical public HTTPS URL ending in `/mcp`. Set `ACCESSLINT_VOICEOVER_EMBEDDED_MCP_PORT` if the Mac uses a loopback port other than `18443`.
2. Route that HTTPS URL to the loopback listener and preserve the public `Host` header. The listener authenticates requests with short-lived AccessLint connector tokens bound to this worker, workspace, and user.
3. In Companion Settings, choose **Connect a Mac** and enter the copied code in AccessLint Settings. Select the workspace and the exact Safari test URL. Set the Rails app’s `ACCESSLINT_VOICEOVER_EMBEDDED_WORKER_ID` to the enrolled worker’s ID, and set the connector’s `MCP_VOICEOVER_EMBEDDED_URL` to the same HTTPS URL.

Before replacing a polling or SSH deployment, enroll its replacement and route the connector to the embedded endpoint. Check that the previous desktop is idle and that its cleanup has completed. Disconnect the old worker after the connector uses the replacement.

Hosted sessions close after 45 seconds without a navigation command or after five minutes. If cleanup cannot be verified, the `embedded-gateway/desktop.lease` marker remains under the companion’s Application Support directory. Verify desktop recovery before removing that marker.

## Run a VoiceOver session

Start your test site locally, then ask either client to run a check. Replace the URL with your test page.

> Use the VoiceOver MCP to open http://localhost:3000/checkout, read the current item, move forward once, and tell me what VoiceOver says. Close the session and confirm cleanup when you’re done.

1. Call `voiceover_session_open` with an authorized test `url` to open a dedicated Safari window, or with an `applicationId` such as `com.apple.TextEdit` to attach to that app’s existing foreground window. The companion starts VoiceOver if needed.
2. Pass the returned `sessionId` and a fresh `commandId` to `voiceover_session_command`. Use `{"kind":"read"}` for current-item speech or `{"kind":"move","direction":"forward"}` to move the VoiceOver cursor. Use `{"kind":"observe"}` to get the last phrase and both cursor texts.
3. Use `{"kind":"act","action":"vo-rotor"}` to open the rotor. Send rotor navigation and selection as separate actions, such as `right`, `down`, `return`, or `escape`. The companion checks the window before and after the action. Its AppleScript helper also checks the bundle ID, PID, and exact window title before sending input.
4. Call `voiceover_session_close` when finished. If it reports `closing`, use `voiceover_session_status` until it reports the cleanup receipt. Look up a lost command reply with the session and command IDs before deciding whether to send another action.

Keep the test window foreground throughout the session. The companion begins cleanup if the window loses focus, closes browser windows it opened, and restores VoiceOver to its initial state.

Safari WebDriver can intercept desktop input sent to its automation windows. For a test that needs keyboard input delivered to Safari itself, open the test page in a regular Safari window and target `applicationId: "com.apple.Safari"`. [Safari WebDriver input isolation](https://developer.apple.com/documentation/safari-developer-tools/webdriver/#Glass-Panes)

## Permissions

Native reads and moves use XCTest. The companion’s AppleScript actions and observations require macOS Accessibility and Automation grants. Call `voiceover_status` with `checkPermissions: true` for a read-only check. If macOS permits Automation but phrase or cursor sampling fails, check **VoiceOver Utility → General → Allow VoiceOver to be controlled with AppleScript**. [macOS Accessibility access](https://support.apple.com/guide/mac-help/mh43185/mac) · [Automation access](https://support.apple.com/guide/mac-help/mchl108e1718/mac) · [VoiceOver scripting settings](https://support.apple.com/guide/voiceover/cpvougen/mac)

## Develop and build

Run from the repository root with the repository’s version of Bun.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:voiceover
bun run --filter @accesslint/voiceover-mcp check
bash packages/voiceover-engine/companion/build.sh
```

With the app closed, set `ACCESSLINT_VOICEOVER_TEST_EXECUTABLE` to its `Contents/MacOS/voiceover-mcp` path to run the stdio smoke test through the launcher.
