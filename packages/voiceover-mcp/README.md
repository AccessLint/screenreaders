# AccessLint VoiceOver MCP

`@accesslint/voiceover-mcp` runs a local MCP server over standard input and output. Use Node.js 22 or later in the logged-in macOS desktop session you want to test.

## Choose a mode

- **Default** uses the included AppleScript helpers to observe and control VoiceOver in a selected foreground window. Follow the setup for Codex or Claude Code in the [VoiceOver Testing plugin](https://github.com/AccessLint/voiceover-agent-skills).
- **Safari preview** uses the SDK to open a test URL in its own Safari window. Start the server with `--safari-preview` on an Apple silicon Mac with macOS 27 or later, full Xcode 27 or later, and Safari WebDriver enabled. [Safari setup and system requirements](../voiceover/README.md#requirements)

Use one mode at a time on a test desktop. In Safari preview mode, keep the Safari automation window in the foreground. The runner stops the session and starts cleanup if the window loses focus, even between commands.

## Try the Safari preview from a checkout

Run these commands from the repository root. The server name `voiceover` matches the plugin's Codex Interrupt hook.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run --filter @accesslint/voiceover build
bun run --filter @accesslint/voiceover-mcp build
codex mcp add voiceover -- node "$PWD/packages/voiceover-mcp/lib/voiceover-mcp.cjs" --safari-preview
```

1. Call `voiceover_session_open` with the HTTP or HTTPS test URL.
2. Use the returned `sessionId` with `voiceover_session_command` to read current speech or move the cursor. Give each new command its own `commandId`.
3. If a reply is lost, look up the receipt with `voiceover_session_status` using the session and command IDs.
4. Call `voiceover_session_close` when finished. If cleanup is still running, poll `voiceover_session_status` until it reports the result.

## Develop and package

From the repository root, run the type check and test suite after installing dependencies.

```sh
bun run --filter @accesslint/voiceover-mcp check
bun run --filter @accesslint/voiceover-mcp test
```

`npm pack --workspace @accesslint/voiceover-mcp` builds the server and packages its executable, AppleScripts, and third-party notices. The server pins the SDK version and loads the SDK from its own installed package, where it can find its Xcode project.

After both packages are published, configure the plugin's stdio launcher to use a pinned release.

```sh
npx --yes @accesslint/voiceover-mcp@0.1.0
```

Set `ACCESSLINT_VOICEOVER_TEST_EXECUTABLE` to the installed executable path to test the packaged server over stdio. On a dedicated Mac desktop, also set `ACCESSLINT_VOICEOVER_TEST_URL` to a local fixture URL to test opening Safari, navigation, and cleanup.
