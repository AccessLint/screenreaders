# VoiceOver Companion MCP

Use the AccessLint MCP connector to navigate Safari with VoiceOver and read its speech. Each connected Mac serves one test URL.

## Run a VoiceOver session

Add `https://mcp.accesslint.com/mcp` to your MCP client. Sign in and select the workspace with the connected Mac.

1. Call `voiceover_session_open` with `url` set to the exact test URL. Save the returned `sessionId`.
2. Call `voiceover_session_command` with `sessionId`, a new `commandId`, and one of these values for `command`. The response includes `speech`. Reuse a `commandId` only to retry the same command.
   - `{"kind":"read"}` reads the current item.
   - `{"kind":"move","direction":"forward"}` moves to the next item and reads it.
3. Call `voiceover_session_close` with `sessionId`. If the phase is `closing`, poll `voiceover_session_status` with the same ID until you get a cleanup receipt.

**Keep the Safari test window in the foreground.** Losing focus ends the session. Sessions also end after 45 seconds without a command or five minutes total.

## Connect a Mac to AccessLint

This build requires an AccessLint deployment that supports `/api/v1/voiceover_worker/embedded`.

1. Check the [Mac requirements](../voiceover/README.md#requirements) and [build VoiceOver Companion](../voiceover-engine/README.md).
2. Before launching Companion, set `ACCESSLINT_VOICEOVER_EMBEDDED_MCP_URL` to the Mac’s public HTTPS endpoint, such as `https://mac.example.com/mcp`. Forward requests to `127.0.0.1:18443` and preserve the public `Host` header.
3. In Companion Settings, choose **Connect a Mac**. Paste the code into AccessLint Settings within 10 minutes, then select the workspace and test URL.
