# VoiceOver MCP service

## Build the worker

On the build Mac, install the workspace dependencies and build the worker and observer.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:voiceover-mcp
bun run --filter @accesslint/voiceover build:observer
```

## Run a local MCP session

Enable Safari Remote Automation, turn on VoiceOver and allow VoiceOver to be controlled with AppleScript. Run the authorization command in the logged-in desktop session and approve Accessibility and Automation for AccessLint VoiceOver Observer.

```sh
node packages/voiceover-mcp/lib/cli.js authorize
```

Configure the MCP client to launch the following command with a fixture URL reachable from Safari. Each client can open only its configured URL. Closing stdin ends the session and starts desktop cleanup.

```sh
node packages/voiceover-mcp/lib/cli.js stdio --test-url https://example.com/
```
