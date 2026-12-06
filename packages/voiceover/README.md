# AccessLint VoiceOver

`@accesslint/voiceover` runs VoiceOver sessions in Safari or a foreground macOS app. Use `withVoiceOver()` to move the VoiceOver cursor and read its speech from TypeScript.

## Requirements

- Apple silicon Mac running macOS 27 or later, in a logged-in desktop session.
- [VoiceOver Companion running on the test Mac](#use-the-macos-companion-development-build).
- Node.js 22 or later and a full installation of Xcode 27 or later. Select Xcode with `xcode-select` or set `DEVELOPER_DIR` to its `Contents/Developer` directory.
- URL targets require Safari WebDriver. Run `/usr/bin/safaridriver --enable` or enable remote automation in Safari's Developer settings. [Safari WebDriver setup](https://developer.apple.com/documentation/safari-developer-tools/macos-enabling-webdriver)

> **Keep the test window in the foreground.** The runner stops the session and starts cleanup if that window loses focus, even between commands. Runs use the desktop and can affect its focus and audio.

## Interactive sessions

### Use the macOS companion development build

From this repository, run `bash packages/voiceover/companion/build.sh` on the test Mac. The script
builds `VoiceOver Companion.app` under `tmp/voiceover-companion` using the selected Xcode and bundles
Node.js for the app and its MCP launcher. Move the app to its intended location, then open it and
choose **Settings…** from the AccessLint logo in the menu bar. Click **Copy SDK Access** and paste
the `export` into the shell that launches your tests.

The grant works for 30 minutes. **Stop Session** closes the current session and returns VoiceOver
to its starting state. **Revoke All Access** in Settings ends the grants and stops active
automation. Keep the copied grant private, and use a fresh one after restarting the app. SDK scripts,
Playwright, and Vitest inherit the `ACCESSLINT_VOICEOVER_COMPANION` grant from the shell that starts them.

The development app uses the requirements above, including Xcode and Safari WebDriver. Additional
keyboard actions and phrase observations use the macOS Accessibility and Automation permissions of
the executing processes. Check the desktop lock with `getVoiceOverLockStatus()` if the menu reports
unverified cleanup.

### Connect the bundled MCP server

Open **Settings…** from the AccessLint logo in the menu bar and click **Copy Codex Setup**.
Run the copied command on the test Mac to register `voiceover_companion`. For another stdio MCP client, use the app's
`Contents/MacOS/voiceover-mcp` executable as the server command.

When the client first calls `voiceover_session_open`, choose **Allow MCP Access** in the menu.
The approval lasts for 30 minutes or until the client disconnects. Use **Revoke All Access** in
Settings to end approved MCP connections and copied SDK access. The app owns the desktop session
and restores VoiceOver when the client disconnects. Client configuration only needs the launcher
path.

### Open a session

Pass an absolute HTTP or HTTPS URL as a string or `URL` object, with credentials omitted. `withVoiceOver()` opens a dedicated Safari automation window, runs your callback, and closes the window when the callback finishes or throws. It returns the callback's result after verified cleanup.

```ts
import { withVoiceOver } from '@accesslint/voiceover';

const speech = await withVoiceOver('https://example.com', async (session) => {
  const initial = await session.currentSpeech();
  const next = await session.move('forward');
  return { initial, next };
});

console.log(speech);
```

`currentSpeech()` samples the current item. `move(direction)` moves the cursor `forward`, `backward`, `in`, or `out` and samples the response. Both return a string or `null` if the command completes without speech. Speech can include browser controls and startup announcements. Both methods accept `{ signal }` for command cancellation and throw a `VoiceOverCommandError` with a `receipt` when a command is blocked or interrupted.

For test runner integrations, see the [Playwright](../voiceover-playwright/README.md) and [Vitest](../voiceover-vitest/README.md) fixtures. For agent-driven testing, see the [VoiceOver MCP](../voiceover-mcp/README.md).

### Test a foreground macOS app

Bring the intended app window to the foreground, then pass its application bundle identifier to `withVoiceOver()` or `openVoiceOver()`. Both accept a bundle ID string or an object such as `{ applicationId: 'com.apple.TextEdit' }`.

```ts
const speech = await withVoiceOver('com.apple.TextEdit', (session) => session.currentSpeech());
```

The SDK attaches to the existing window and returns a session with `applicationId`. It checks the frontmost app and original window throughout the session. Cleanup restores VoiceOver and leaves the app window open.

### Keep a session open across tool calls

Use `openVoiceOver()` when a caller needs to keep the same session across separate requests. For example, an agent can explore a checkout page one step at a time through an MCP server.

1. The agent asks to open the checkout URL. The server calls `openVoiceOver(url)`, stores the session, and returns its ID.
2. The agent sends that ID in a new call to read `session.currentSpeech()`. If it hears “web area,” it can ask the server to call `session.move('in')`. If it hears the checkout heading, it can ask to move `forward` to inspect the next item.
3. When the agent finishes or disconnects, the server calls `session.close()` and checks the cleanup receipt.

Each tool call returns before the agent decides what to do next. The server can look up the same session by ID on each call. Using `withVoiceOver()` for this flow would require keeping its callback pending and routing later calls into it.

The optional `{ signal }` argument to `openVoiceOver()` cancels startup. If a script manages the session directly, call `session.close()` in a `finally` block.

For an agent command that needs additional desktop input, `session.window()` returns the verified bundle ID, PID, and window title. Recheck that identity immediately before sending input and call `session.window()` again before reporting the result. `session.signal` aborts when the SDK closes the session.

### Cancel a session

Pass `{ signal }` as the third argument to `withVoiceOver()`. This example gives startup and the speech command 60 seconds combined.

```ts
import { withVoiceOver } from '@accesslint/voiceover';

const signal = AbortSignal.timeout(60_000);

const speech = await withVoiceOver(
  'https://example.com',
  (session) => session.currentSpeech({ signal }),
  { signal },
);
```

The session stops on cancellation and the promise rejects after cleanup. For manual cancellation, pass an `AbortController`'s signal and call `controller.abort()` when you want to stop. The session also expires on its own after 60 seconds idle or five minutes from startup.

### Command receipts

Use `session.run({ id, command }, { signal })` to track a command by ID. Repeating the same ID and command retrieves its receipt without sending the command again. Use `session.receipt(id)` to look up a command and `session.status()` to inspect the session.

- A completed receipt identifies whether the speech came from a current-item sample (`current-speech`) or a move (`move-response`). The native VoiceOver service supplies speech. The runner verifies the Safari process, original window, and visible web view before sending a command and before reporting its speech. [Apple's XCTest VoiceOver service](https://developer.apple.com/documentation/xcuiautomation/xcuivoiceoverservice)
- A move receipt can report `cursorProgress` as `changed`, `unchanged`, or `unknown`. `cursorProgressSource` tells you whether the runner used a cursor sample (`cursor-sample`) or compared nonempty utterances (`speech`). When a cursor sample is inconclusive or unavailable, identical speech on consecutive forward moves can indicate `unchanged`. On a backward move after a forward move, different speech can indicate `changed` and identical speech can indicate `unchanged`.
- An interrupted receipt reports why the command stopped and whether it reached VoiceOver. If delivery is uncertain, the session closes with `dispatch: 'unknown'`. A move can also report `dispatch: 'sent'` and omit speech if the target check fails after the move. If an idle session loses focus, `session.status().cleanup` records why it closed, and `withVoiceOver()` reports the interruption even if the callback issues no further commands.

### Guarded actions and observations

Use `session.run({ id, command: { kind: 'act', action: 'vo-rotor' } })` to open the rotor. Send rotor navigation or selection as separate actions, such as `right`, `down`, `return`, or `escape`. Use `session.run({ id, command: { kind: 'observe' } })` to sample the last spoken phrase, VoiceOver cursor text, and keyboard cursor text. Actions can return a baseline and subsequent samples. Observations describe what VoiceOver last spoke and what the cursors point to at the time of sampling.

The SDK verifies the original window before and after each command and holds the session's command guard while input and sampling are in flight. These commands use Accessibility and Automation permissions for the process running the SDK. Enable **Allow VoiceOver to be controlled with AppleScript** in VoiceOver Utility. Safari can intercept keyboard input in WebDriver automation windows. For a test that needs keyboard input delivered to Safari, attach to a regular foreground window with `{ applicationId: 'com.apple.Safari' }`.

## Desktop lock recovery

Sessions run one at a time behind a desktop lock. If VoiceOver starts out disabled, the SDK starts it in the background. At shutdown it closes any Safari automation window it opened and restores VoiceOver to its initial enabled state. The cleanup receipt reports the browser and VoiceOver results separately. If cleanup cannot be verified, the lock remains in place alongside the diagnostics directory. Check that directory for the Xcode log and any result bundle XCTest produced.

Inspect a retained lock from the Mac and user account that ran the test.

```ts
import { getVoiceOverLockStatus } from '@accesslint/voiceover';

console.log(getVoiceOverLockStatus());
```

After an interrupted run, pass the reported run ID to `recoverVoiceOverLock(runId)` from the same desktop session. Recovery checks the previous processes and the cleanup record before archiving the lock. If VoiceOver is still in a different enabled state, restore its original state and retry. A lock with missing ownership or launch evidence stays in place.

## macOS permission checks

Import `getVoiceOverRunning()` and `getVoiceOverPermissions()` from `@accesslint/voiceover/macos` to check whether VoiceOver is running and enabled, and to report Accessibility trust and Automation status for the calling host without prompting.

## Development

Build from the repository root with Bun 1.4.5.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:voiceover
```

### XCTest runner and protocol

Xcode builds and ad-hoc signs the XCTest runner on the first run for a given set of native sources, Xcode installation, toolchain, SDK, and destination. The SDK caches the runner and `.xctestrun` under `~/Library/Caches/com.accesslint.voiceover/xcode` and uses `xcodebuild test-without-building` on later runs. It rebuilds if the cache entry is incomplete or the inputs change. Each run has separate control files, logs, and any Xcode result bundle it produces.

- `src/safari-target.ts` owns the WebDriver session. It temporarily marks the page title so XCTest can match the native window, then restores the title before VoiceOver starts.
- `src/runner-socket.ts` and `native/RunnerSocket.swift` handle the WebSocket transport. The SDK opens an ephemeral IPv4 loopback port and gives the signed runner the endpoint and a one-time upgrade credential through a versioned `session.json`. The SDK alone writes session files. It records launch intent and cleanup evidence in the desktop lock before acknowledging ownership changes. An advisory guard serializes lock acquisition, release, and recovery.
- `src/runner-protocol.ts` defines the Zod validators and generates the [wire schema](schema/runner.schema.json). Use `#/$defs/hostToRunner` or `#/$defs/runnerToHost` for socket messages and `#/$defs/bootstrap` for startup data. Swift uses Foundation codecs. Contract tests check both implementations against shared startup, ownership, command, and reply fixtures.

After changing the protocol, use JSON Schema-compatible constraints and run `bun run --filter @accesslint/voiceover schema:generate` to regenerate the schema.
    bun run test:voiceover
