# AccessLint VoiceOver

Capture VoiceOver speech and issue navigation commands in headed Playwright WebKit on macOS. The package requires an Apple silicon Mac with macOS 27 or later, full Xcode 27 or later, Node.js 22 or later, and a logged-in graphical session. Run `npx playwright install webkit` in the project that uses the package. Keep a single headed Playwright WebKit app and window open during a session.

```ts
import { captureVoiceOver } from '@accesslint/voiceover';

const { utterances } = await captureVoiceOver('https://example.com');
console.log(utterances);
```

`captureVoiceOver(url, { signal })` accepts an absolute HTTP or HTTPS string or `URL` without embedded credentials. The optional `AbortSignal` requests a stop and allows XCTest to finish cleanup. The function resolves to a `VoiceOverTranscript` with the normalized request URL, utterances, and `voiceOverRestored: true`. The SDK launches and closes WebKit for this capture. The transcript can include browser chrome and startup announcements. Automatic container navigation recognizes English VoiceOver announcements.

Capture takes up to eight navigation steps and reports `stopReason: 'move-limit'` when it uses that budget. On a controlled page, give an accessible element a distinctive label and pass `{ endMarker: 'Your distinctive label' }`. Capture stops with `stopReason: 'marker-reached'` when an utterance contains that literal text, and includes the matching utterance in the transcript.

Callers that handle SIGINT and SIGTERM can pass `handleProcessSignals: false` with their abort signal so Playwright leaves shutdown to the caller. The VoiceOver CLI uses this option to wait for desktop cleanup before exiting.

Capture rejects when speech is absent or restoration cannot be verified. Errors from a started run include its diagnostic directory, which holds the Xcode log and any result bundle XCTest produced. Use `voiceover lock status` to inspect a retained lock, then `voiceover lock recover <run-id>` to verify cleanup and archive it. If Command Line Tools is selected, set `DEVELOPER_DIR` to the full Xcode installation's `Contents/Developer` directory.

The SDK opens the system VoiceOver app in the background when VoiceOver starts off. XCTest reads speech and navigates the verified target window, and the SDK restores VoiceOver to its initial enabled state during cleanup.

Xcode builds and ad-hoc signs the XCTest runner locally on the first run for a given set of native sources, Xcode installation, toolchain, SDK, and destination. The SDK stores the completed runner and `.xctestrun` under `~/Library/Caches/com.accesslint.voiceover/xcode` and runs later sessions with `xcodebuild test-without-building`. An incomplete or changed cache entry is rebuilt. Each session still gets its own control files, logs, and Xcode result bundle.

Install `@accesslint/voiceover-cli` for the `voiceover` executable.

## Interactive sessions

```ts
import { withVoiceOver } from '@accesslint/voiceover';

await withVoiceOver('http://localhost:8000/', async (session) => {
  const current = await session.run({ id: 'initial', command: { kind: 'read' } });
  console.log(current);

  const next = await session.run({
    id: 'next',
    command: { kind: 'move', direction: 'forward' },
  });
  console.log(next);
});
```

Use `openVoiceOver(url, { signal })` when the lease must live across calls, as in an MCP server. Its signal cancels startup. Once open, call `session.close()` in a `finally` block and check the cleanup receipt. Read and the four move directions (`forward`, `backward`, `in`, and `out`) return a speech snapshot or `null` when the operation produces no speech.

Keep the matched WebKit window in the foreground. The runner checks the WebKit process, original window, and visible web view before dispatch and before accepting speech. XCTest reports the utterance from the VoiceOver service and exposes no cursor element or tab identity. A completed receipt identifies whether speech came from a current-item sample or a move response. [Apple's XCTest VoiceOver service](https://developer.apple.com/documentation/xcuiautomation/xcuivoiceoverservice)

The session expires after 60 seconds without a command or five minutes from startup. Each accepted command has a caller-supplied ID. Repeating the same ID and command recovers the result without moving the cursor again. `session.receipt(id)` and `session.status()` read the stored state. Pass a separate signal to `session.run` to cancel a command. When delivery is uncertain, the session closes and reports `dispatch: 'unknown'`. A move can report confirmed delivery and withhold speech if the target check after dispatch fails.

The session shares the capture lock. A cleanup receipt separately reports VoiceOver state and browser ownership or teardown. When cleanup cannot be verified, the lock stays in place alongside a diagnostic directory. Both capture and interactive sessions use the graphical desktop and can affect focus and audio on that desktop.

## Attach to a headed Playwright WebKit page

Use `withWebKitVoiceOver(page, callback)` after Playwright opens an HTTP or HTTPS page in headed WebKit. The SDK expects one local Playwright WebKit process, one window, and one page in the browser.

```ts
import { withWebKitVoiceOver } from '@accesslint/voiceover';

await withWebKitVoiceOver(page, async (session) => {
  console.log(await session.run({ id: 'first', command: { kind: 'read' } }));
});
console.log(await page.title());
```

The SDK temporarily marks the page title, brings the single WebKit app to the foreground, and matches its native window before enabling VoiceOver. It restores the page title, then checks the pinned native window and Playwright page around reads and moves. For an explicit lease, call `attachVoiceOverToWebKit(page)` and await `session.close()` before closing Playwright. The cleanup receipt reports `browser: 'playwright-owned'`. [Playwright fixture and live smoke test](../voiceover-playwright/README.md)

## Development

The SDK starts a per-run WebSocket on an ephemeral IPv4 loopback port. Its versioned `session.json` provides the endpoint and a one-time upgrade credential to the signed XCTest runner. Only the SDK writes files in the session directory. It records launch intent and cleanup evidence in the desktop lock before acknowledging the runner's ownership changes. A persistent advisory guard serializes acquisition, release, and recovery.

`src/runner-socket.ts` and `native/RunnerSocket.swift` implement the transport. The Zod definitions in `src/runner-protocol.ts` validate incoming messages and generate [the wire schema](schema/runner.schema.json). Use `#/$defs/hostToRunner` or `#/$defs/runnerToHost` for one socket direction and `#/$defs/bootstrap` for the startup file. Swift uses its Foundation codecs, and the contract tests check both implementations against the shared fixtures. After changing the protocol, regenerate the schema with `bun run --filter @accesslint/voiceover schema:generate`. Use JSON Schema-compatible constraints and keep the shared fixtures focused on startup, ownership, and the command and reply path.

`src/webkit-attachment.ts` owns the title handshake and Playwright page checks.

Run these commands from the repository root with Bun 1.4.5.

    bun install
    bun run build:voiceover
    bun run test:voiceover
