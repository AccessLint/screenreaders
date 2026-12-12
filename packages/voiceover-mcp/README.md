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

## Enroll a hosted worker

Install cloudflared 2025.4.0 or later and complete the desktop authorization above. Run these commands as the desktop user. Open the enrollment link in your browser and approve the workspace and exact Safari test URL before starting the service.

```sh
node packages/voiceover-mcp/lib/cli.js enroll
node packages/voiceover-mcp/lib/cli.js serve
```

Use `node packages/voiceover-mcp/lib/cli.js doctor` to check the assignment and permissions. Run `node packages/voiceover-mcp/lib/cli.js wait` in another terminal to verify the assigned tunnel. Set `VOICEOVER_CLOUDFLARED` to an absolute executable path if cloudflared is outside the launch environment's PATH.

After disconnecting this Mac in AccessLint, run `node packages/voiceover-mcp/lib/cli.js enroll --renew` to request a fresh approval link. Normal enrollment resumes with the saved credential.

## Use the hosted MCP

Clients connect to their AccessLint MCP endpoint. Open the approved URL with `voiceover_session_open`. The hosted connector checks the tunnel, reserves a Mac and returns a session ID. Use `voiceover_session_command` with that session ID and a unique command ID to read or move. Retry the same command ID after a lost reply. Call `voiceover_session_close` and poll `voiceover_session_status` for the cleanup receipt. The service preserves its desktop lease marker if cleanup is unverified.

Read receipts label the verified cursor text `cursor-text`. Move receipts label a changed sample `move-announcement` and return no speech when a changed announcement cannot be matched to the new cursor text. The backend verifies the Safari process, window, URL, and VoiceOver cursor location. The automation window retains its session title marker until it closes. VoiceOver starts out running and stays enabled at the end of a session.
