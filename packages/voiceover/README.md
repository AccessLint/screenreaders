# AccessLint VoiceOver

`@accesslint/voiceover` runs VoiceOver sessions in Safari or a foreground macOS app. Use `withVoiceOver()` to move the VoiceOver cursor and read its speech from TypeScript.

## Requirements

- Apple silicon Mac running macOS 27 or later, in a logged-in desktop session.
- Node.js 22 or later and a full installation of Xcode 27 or later. Select Xcode with `xcode-select` or set `DEVELOPER_DIR` to Xcode’s `Contents/Developer` directory.
- URL targets require Safari WebDriver. Run `/usr/bin/safaridriver --enable` or enable remote automation in Safari's Developer settings. [Safari WebDriver setup](https://developer.apple.com/documentation/safari-developer-tools/macos-enabling-webdriver)

> **Keep the test window in the foreground.** The runner stops the session and starts cleanup if that window loses focus, even between commands. Runs use the desktop and can affect its focus and audio.

## Run locally

```sh
npm install @accesslint/voiceover
```

To read, move, activate web items and enter test text in a dedicated Safari test window, pass `{ backend: 'apple-events' }` to `openVoiceOver()` or `withVoiceOver()`. This backend uses the observer shipped in the npm package and runs without Xcode or Command Line Tools on Apple silicon macOS 27 or later. Enable Safari WebDriver, start VoiceOver, and grant **AccessLint VoiceOver Observer** Accessibility and VoiceOver Automation access in the logged-in account. From a source checkout, build the observer with `bun run --filter @accesslint/voiceover build:observer`.

Completed Apple Events reads and moves expose both `cursorText` and `lastPhrase` through `session.run()`. VoiceOver can report `Reviews link` under the cursor while speaking `link Reviews`. The SDK preserves each order.

- A read returns `cursorText` as `speech` with source `cursor-text`. A matching `lastPhrase` may predate the read.
- A move returns `lastPhrase` as `speech` with source `move-announcement`. If no fresh phrase matches a cursor change, both are `null`. The receipt still includes the final `cursorText` when available.

The Apple Events backend accepts two `act` commands. Use `{ kind: 'act', action: 'vo-activate' }` to perform the default action under the VoiceOver cursor. The observer checks that the center of the cursor is over web content in the marked window. Use `{ kind: 'act', action: 'type-test-text', text: 'Ada' }` to send printable ASCII test data to the focused editable field through Safari WebDriver. The receipt includes the baseline and the sample after input. Never use credentials or other sensitive data.

The Apple Events backend keeps Safari on its starting URL by default. Pass `navigation: 'same-site'` to allow other pages on the same registrable domain, including sibling subdomains. A navigation outside that domain returns `blocked` and leaves the session open. Keep the automation window in front. For agent-driven tests in a local VM, see [Screen Reader Lab](../voiceover-mcp/README.md#install-the-plugin). You can also [connect a Mac through AccessLint](../voiceover-mcp/README.md#use-the-hosted-mcp).

Run your script in the logged-in desktop session on the Mac you want to test. The SDK builds the XCTest runner and Swift observation helper on first use and caches them under `~/Library/Caches/com.accesslint.voiceover/xcode`. Allow extra time for the first run. Playwright and Vitest use the same local SDK.

If you previously used a menu bar app, quit it and remove the SDK access export from your shell. Run only trusted tests. Your Node process now controls the desktop directly. For [keyboard actions and observations](#guarded-actions-and-observations), check the permissions of the terminal, IDE or test runner that launches Node.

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

For test runner integrations, see the [Playwright](../voiceover-playwright/README.md) and [Vitest](../voiceover-vitest/README.md) fixtures.

### Navigate the web rotor

In a Safari session with `{ backend: 'apple-events' }`, check that `session.capabilities` includes `rotor`. Move to an item on the page and call `session.run({ id: 'open', command: { kind: 'rotor', action: 'open' } })`. The observer uses the default Control-Option-U shortcut. Keep Safari in front and leave the keyboard idle during the session.

Check `rotorOpen` on the observed receipt. While it is true, use `next-list` or `previous-list` to change lists and `next-item` or `previous-item` to browse items. Each action needs its own command ID. The highlighted item can appear in `after.phrase` while the VoiceOver cursor still points at the page. Lists and their order depend on the page and VoiceOver settings.

Use `select` to jump to the highlighted item or `cancel` to dismiss the menu. Read the cursor after the menu closes to confirm the destination. The session blocks ordinary movement, activation and typing while the rotor is open. Closing the session also dismisses its open rotor.

### Test a foreground macOS app

Bring the intended app window to the foreground, then pass its application bundle identifier to `withVoiceOver()` or `openVoiceOver()`. Both accept a bundle ID string or an object such as `{ applicationId: 'com.apple.TextEdit' }`.

```ts
const speech = await withVoiceOver('com.apple.TextEdit', (session) => session.currentSpeech());
```

The SDK attaches to the existing window and returns a session with `applicationId`. It checks the frontmost app and original window throughout the session. Cleanup restores VoiceOver and leaves the app window open.

### Manage the session yourself

Use `openVoiceOver()` to keep a session across calls. Its optional `{ signal }` cancels startup. Call `close()` in a `finally` block and check the cleanup receipt before starting another session.

```ts
import { openVoiceOver } from '@accesslint/voiceover';

const session = await openVoiceOver('https://example.com');
try {
  console.log(await session.currentSpeech());
  console.log(await session.move('forward'));
} finally {
  const cleanup = await session.close();
  if (cleanup.status !== 'verified') {
    throw new Error(`Check VoiceOver cleanup in ${cleanup.diagnostics}`);
  }
}
```

`session.window()` returns the verified bundle ID, PID, and window title. `session.signal` aborts when the session closes.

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

Commands in a session run one at a time, in the order you submit them. If you cancel a queued command or close the session before it starts, `run()` returns an interrupted receipt with `dispatch: 'not-sent'`.

- A completed receipt identifies whether the speech came from a current-item sample (`current-speech`) or a move (`move-response`). The native VoiceOver service supplies speech. The runner verifies the Safari process, original window, and visible web view before sending a command and before reporting its speech. [Apple's XCTest VoiceOver service](https://developer.apple.com/documentation/xcuiautomation/xcuivoiceoverservice)
- A move receipt can report `cursorProgress` as `changed`, `unchanged`, or `unknown`. `cursorProgressSource` tells you whether the runner used a cursor sample (`cursor-sample`) or compared nonempty utterances (`speech`). When a cursor sample is inconclusive or unavailable, identical speech on consecutive forward moves can indicate `unchanged`. On a backward move after a forward move, different speech can indicate `changed` and identical speech can indicate `unchanged`.
- An interrupted receipt reports why the command stopped and whether it reached VoiceOver. If delivery is uncertain, the session closes with `dispatch: 'unknown'`. A move can also report `dispatch: 'sent'` and omit speech if the target check fails after the move. If an idle session loses focus, `session.status().cleanup` records why it closed, and `withVoiceOver()` reports the interruption even if the callback issues no further commands.

### Guarded actions and observations

The SDK exports `voiceOverActions`, a map from labels to every supported `act` action. Use `session.run({ id, command: { kind: 'act', action: voiceOverActions['VO+Space'] } })` to activate the item under the VoiceOver cursor. For `voiceOverActions['Type test text']`, include a `text` field containing printable ASCII in the command.

Use `session.run({ id, command: { kind: 'act', action: 'vo-rotor' } })` to open the rotor. Send rotor navigation or selection as separate actions, such as `right`, `down`, `return`, or `escape`. Use `session.run({ id, command: { kind: 'observe' } })` to sample the last spoken phrase, VoiceOver cursor text, and keyboard cursor text. Actions can return a baseline and subsequent samples. Observations describe what VoiceOver last spoke and what the cursors point to at the time of sampling.

The SDK verifies the original window before and after each command and holds the session's command guard while input and sampling are in flight. Allow Accessibility and Automation access to System Events and VoiceOver for the app macOS identifies when you run your tests. Enable **Allow VoiceOver to be controlled with AppleScript** in VoiceOver Utility. Safari can intercept keyboard input in WebDriver automation windows. For a test that needs keyboard input delivered to Safari, attach to a regular foreground window with `{ applicationId: 'com.apple.Safari' }`.

## Desktop lock recovery

Sessions run one at a time behind a desktop lock. If VoiceOver starts out disabled, the SDK starts it in the background. At shutdown it closes any Safari automation window it opened and restores VoiceOver to its initial enabled state. The cleanup receipt reports the browser and VoiceOver results separately. If cleanup cannot be verified, the lock remains in place alongside the diagnostics directory. Check that directory for the Xcode log and any result bundle XCTest produced.

Use an `AbortSignal` or close the session to let it finish cleanup. If the Node process exits before cleanup, including when a signal terminates it, a Safari automation session or desktop lock can remain. Run the installed diagnostics tool on the same Mac and user account. Inspect the status first. Once the test has stopped, use the reported run ID to attempt recovery.

```sh
npx --no-install voiceover-diagnostics status
npx --no-install voiceover-diagnostics recover RUN_ID
```

The next session attempts recovery under the same exclusive lock as the diagnostics tool. It checks the previous processes and cleanup record before archiving the lock. The journal records the macOS boot identifier so a reused process ID after a reboot cannot keep a session active. A pending Safari session requires a reboot and confirmation that Safari and WebDriver have exited. If VoiceOver's enabled state changed, restore its original state and retry. A lock with missing ownership or launch evidence stays in place.

## Development

Build from the repository root with Bun 1.4.5.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:voiceover
```

The SDK opens Safari through WebDriver for URL targets and attaches to the foreground window for application targets. It communicates with the XCTest runner over a loopback WebSocket using a one-time credential. On subsequent runs, the SDK uses `xcodebuild test-without-building` when the cached products match the sources, toolchain, SDK and destination.

After changing `src/runner-protocol.ts`, run `bun run --filter @accesslint/voiceover schema:generate` to update the wire schema. The TypeScript and Swift contract tests share the fixtures in `test/runner-contract.json`.
