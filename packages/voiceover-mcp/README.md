# AccessLint VoiceOver MCP

`@accesslint/voiceover-mcp` runs the VoiceOver SDK over standard input and output. Use Node.js 22 or later on a logged-in Apple silicon Mac with macOS 27 and Xcode 27 or later. URL targets also require Safari WebDriver. [SDK requirements](../voiceover/README.md#requirements)

## Build from a checkout

Run these commands from the root of a `screenreaders` checkout with the repository’s version of Bun.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run --filter @accesslint/voiceover build
bun run --filter @accesslint/voiceover-mcp build
```

Run the registration command for your client from that same directory. The command saves absolute paths so you can use the server from other projects.

### Claude Code

```sh
claude mcp add --transport stdio --scope user voiceover -- \
  "$(command -v node)" "$PWD/packages/voiceover-mcp/lib/voiceover-mcp.cjs"
```

Open Claude Code in the project you want to test. Run `/mcp` to check that `voiceover` is connected. The user scope makes the server available across your projects. [Claude Code MCP setup](https://code.claude.com/docs/en/mcp#option-3-add-a-local-stdio-server)

### Codex

```sh
codex mcp add voiceover -- \
  "$(command -v node)" "$PWD/packages/voiceover-mcp/lib/voiceover-mcp.cjs"
```

Run `codex mcp list` to confirm registration, then open a new local Codex session and use `/mcp` to check the connection. Codex desktop and the IDE extension share the configuration on the same host. If the first session times out while Xcode builds the runner, set `tool_timeout_sec = 180` under `[mcp_servers.voiceover]` in `~/.codex/config.toml` and retry. [Codex MCP setup](https://developers.openai.com/codex/mcp)

## Run a VoiceOver session

Start your test site locally, then ask either client to run a check. Replace the URL with your test page.

> Use the VoiceOver MCP to open http://localhost:3000/checkout, read the current item, move forward once, and tell me what VoiceOver says. Close the session and confirm cleanup when you’re done.

1. Call `voiceover_session_open` with an authorized test `url` to open a dedicated Safari window, or with an `applicationId` such as `com.apple.TextEdit` to attach to that app’s existing foreground window. The SDK starts VoiceOver if needed.
2. Pass the returned `sessionId` and a fresh `commandId` to `voiceover_session_command`. Use `{"kind":"read"}` for current-item speech or `{"kind":"move","direction":"forward"}` to move the VoiceOver cursor. Use `{"kind":"observe"}` to get the last phrase and both cursor texts.
3. Use `{"kind":"act","action":"vo-rotor"}` to open the rotor. Send rotor navigation and selection as separate actions, such as `right`, `down`, `return`, or `escape`. The MCP checks the SDK’s window scope before and after AppleScript actions. AppleScript also checks the bundle ID, PID, and exact window title before sending input.
4. Call `voiceover_session_close` when finished. If it reports `closing`, use `voiceover_session_status` until it reports the cleanup receipt. Look up a lost command reply with the session and command IDs before deciding whether to send another action.

Keep the test window foreground throughout the session. The SDK begins cleanup if the window loses focus, closes browser windows it opened, and restores VoiceOver to its initial state.

Safari WebDriver can intercept desktop input sent to its automation windows. For a test that needs keyboard input delivered to Safari itself, open the test page in a regular Safari window and target `applicationId: "com.apple.Safari"`. [Safari WebDriver input isolation](https://developer.apple.com/documentation/safari-developer-tools/webdriver/#Glass-Panes)

## Permissions

Native reads and moves use XCTest. The AppleScript actions and observations use the MCP host’s Accessibility and Automation grants. Call `voiceover_status` with `checkPermissions: true` for a read-only check. If macOS permits Automation but phrase or cursor sampling fails, check **VoiceOver Utility → General → Allow VoiceOver to be controlled with AppleScript**. [macOS Accessibility access](https://support.apple.com/guide/mac-help/mh43185/mac) · [Automation access](https://support.apple.com/guide/mac-help/mchl108e1718/mac) · [VoiceOver scripting settings](https://support.apple.com/guide/voiceover/cpvougen/mac)

## Develop and package

Run from the repository root after installing dependencies.

```sh
bun run test:voiceover
bun run --filter @accesslint/voiceover-mcp check
```

`npm pack --workspace @accesslint/voiceover --workspace @accesslint/voiceover-mcp` builds the npm tarballs for both packages.

Set `ACCESSLINT_VOICEOVER_TEST_EXECUTABLE` to the installed executable path to test the packaged server over stdio.
