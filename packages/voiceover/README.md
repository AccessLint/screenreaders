# AccessLint VoiceOver

Capture VoiceOver speech and issue navigation commands in Safari on macOS. The package requires an Apple silicon Mac with macOS 27 or later, full Xcode 27 or later, Node.js 22 or later, and a logged-in graphical session. Enable Safari WebDriver by running `/usr/bin/safaridriver --enable` or enabling remote automation in Safari's Developer settings. [Safari WebDriver setup](https://developer.apple.com/documentation/safari-developer-tools/macos-enabling-webdriver)

```ts
import { captureVoiceOver } from '@accesslint/voiceover';

const { utterances } = await captureVoiceOver('https://example.com');
console.log(utterances);
```

`captureVoiceOver(url, { signal })` accepts an absolute HTTP or HTTPS string or `URL` without embedded credentials. The optional `AbortSignal` requests a stop and allows XCTest to finish cleanup. The function resolves to a `VoiceOverTranscript` with the normalized request URL, utterances, and `voiceOverRestored: true`. The SDK opens and closes an isolated Safari automation window. The transcript can include browser chrome and startup announcements.

Capture takes up to eight navigation steps. After two consecutive forward moves report `cursorProgress: 'unchanged'`, it moves backward once to check for the end of the content. If the probe reports `changed`, capture stops with `stopReason: 'end-of-content'`. If it reports `unchanged` or `unknown`, capture resumes moving forward. The transcript contains speech sampled while advancing, including the initial sample. Capture reports `stopReason: 'move-limit'` when it uses the budget. On a controlled page, give an accessible element a distinctive label and pass `{ endMarker: 'Your distinctive label' }`. Capture stops with `stopReason: 'marker-reached'` when an utterance contains that literal text, and includes the matching utterance in the transcript.

Capture rejects when speech is absent or restoration cannot be verified. Errors from a started run include its diagnostic directory, which holds the Xcode log and any result bundle XCTest produced. If Command Line Tools is selected, set `DEVELOPER_DIR` to the full Xcode installation's `Contents/Developer` directory.

The SDK opens the system VoiceOver app in the background when VoiceOver starts off. XCTest reads speech and navigates the verified target window, and the SDK restores VoiceOver to its initial enabled state during cleanup.

Xcode builds and ad-hoc signs the XCTest runner locally on the first run for a given set of native sources, Xcode installation, toolchain, SDK, and destination. The SDK stores the completed runner and `.xctestrun` under `~/Library/Caches/com.accesslint.voiceover/xcode` and runs later sessions with `xcodebuild test-without-building`. An incomplete or changed cache entry is rebuilt. Each session still gets its own control files, logs, and Xcode result bundle.

For agent-driven testing in Codex or Claude Code, install the [VoiceOver Testing MCP plugin](https://github.com/AccessLint/voiceover-agent-skills).

## Interactive sessions

Pass an absolute HTTP or HTTPS string or `URL` to `withVoiceOver` to have the SDK open and close an isolated Safari automation window.

```ts
import { withVoiceOver } from '@accesslint/voiceover';

await withVoiceOver('http://localhost:8000/', async (session) => {
  const current = await session.currentSpeech();
  console.log(current);

  const next = await session.move('forward');
  console.log(next);
});
```

Use `openVoiceOver(url, { signal })` when the lease must live across calls, as in an MCP server. Its signal cancels startup. Once open, call `session.close()` in a `finally` block and check the cleanup receipt. `currentSpeech()` and `move(direction)` return a speech snapshot or `null` when the command completes without speech. `move` accepts `forward`, `backward`, `in`, and `out`. Both methods accept `{ signal }` for command cancellation and throw a `VoiceOverCommandError` with a `receipt` when a command is blocked or interrupted.

Keep the matched Safari window in the foreground. The runner checks the Safari process, original window, and visible web view before dispatch and before accepting speech. XCTest reports the utterance from the VoiceOver service and exposes no cursor element or tab identity. A completed receipt identifies whether speech came from a current-item sample or a move response. A move receipt can include `cursorProgress` as `changed`, `unchanged`, or `unknown`. A `changed` or `unchanged` result can carry `cursorProgressSource` as `cursor-sample` or `speech`. When the native cursor sample is inconclusive or unavailable, the runner infers `unchanged` from identical nonempty speech on consecutive forward moves. For a backward move immediately following a forward move, it can infer `changed` from different nonempty speech or `unchanged` from identical nonempty speech. [Apple's XCTest VoiceOver service](https://developer.apple.com/documentation/xcuiautomation/xcuivoiceoverservice)

The session expires after 60 seconds without a command or five minutes from startup. Use `session.run({ id, command }, { signal })` when you need to track a command by ID. Repeating the same ID and command recovers the result without moving the cursor again. `session.receipt(id)` and `session.status()` read the stored state. When delivery is uncertain, the session closes and reports `dispatch: 'unknown'`. A move can report confirmed delivery and withhold speech if the target check after dispatch fails.

Switching to another window or app interrupts the session, including while it is idle. The runner restores VoiceOver and closes the Safari automation window. An interrupted command reports the delivery state and the reason. For an idle session, `session.status().cleanup` records why it closed. Scoped calls to `withVoiceOver` report the interruption even when the callback requests no further commands.

The session shares the capture lock. A cleanup receipt separately reports VoiceOver state and browser ownership or teardown. When cleanup cannot be verified, the lock stays in place alongside a diagnostic directory. Both capture and interactive sessions use the graphical desktop and can affect focus and audio on that desktop.

Use the [Playwright Test fixture](../voiceover-playwright/README.md) for tests that run these sessions with Playwright assertions and reporting.

## Desktop lock recovery

Inspect a retained lock from the Mac and user account that ran the test.

```ts
import { getVoiceOverLockStatus } from '@accesslint/voiceover';

console.log(getVoiceOverLockStatus());
```

After an interrupted run, pass the reported run ID to `recoverVoiceOverLock(runId)` from the same graphical session. Recovery checks the previous processes and the cleanup record before archiving the lock. If VoiceOver is still in a different enabled state, restore its original state and retry. A lock with missing ownership or launch evidence stays in place.

## Development

The SDK starts a per-run WebSocket on an ephemeral IPv4 loopback port. Its versioned `session.json` provides the endpoint and a one-time upgrade credential to the signed XCTest runner. Only the SDK writes files in the session directory. It records launch intent and cleanup evidence in the desktop lock before acknowledging the runner's ownership changes. A persistent advisory guard serializes acquisition, release, and recovery.

`src/runner-socket.ts` and `native/RunnerSocket.swift` implement the transport. The Zod definitions in `src/runner-protocol.ts` validate incoming messages and generate [the wire schema](schema/runner.schema.json). Use `#/$defs/hostToRunner` or `#/$defs/runnerToHost` for one socket direction and `#/$defs/bootstrap` for the startup file. Swift uses its Foundation codecs, and the contract tests check both implementations against the shared fixtures. After changing the protocol, regenerate the schema with `bun run --filter @accesslint/voiceover schema:generate`. Use JSON Schema-compatible constraints and keep the shared fixtures focused on startup, ownership, and the command and reply path.

`src/safari-target.ts` owns the WebDriver session. It temporarily marks the page title so XCTest can match the native window, then restores the title before VoiceOver starts.

Run these commands from the repository root with Bun 1.4.5.

    bun install
    bun run build:voiceover
    bun run test:voiceover
