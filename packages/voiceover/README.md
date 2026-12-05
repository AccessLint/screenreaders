# AccessLint VoiceOver

Capture a short transcript of VoiceOver speech from Safari on macOS. Capture requires an Apple silicon Mac with macOS 27 or later, full Xcode 27 or later, Node.js 22 or later, and a logged-in graphical session. Close Safari first so the capture can own the instance it launches.

```ts
import { captureVoiceOver } from '@accesslint/voiceover';

const { utterances } = await captureVoiceOver('https://example.com');
console.log(utterances);
```

`captureVoiceOver(url, { signal })` accepts an absolute HTTP or HTTPS string or `URL` without embedded credentials. The optional `AbortSignal` requests a stop and allows XCTest to finish cleanup. The function resolves to a `VoiceOverTranscript` with the normalized request URL, utterances, and `voiceOverRestored: true`. The transcript can include Safari chrome and startup announcements. Safari may follow redirects. Automatic container navigation recognizes English VoiceOver announcements.

Capture rejects when speech is absent or restoration cannot be verified. Errors from a started session include the directory containing the Xcode log and result bundle. If a failed run attempted to enable VoiceOver and lost XCTest before verifying restoration, it retains the desktop lock. Confirm that the recorded PID and its XCTest runner have exited and that VoiceOver has returned to its prior state before removing the reported lock directory. If Command Line Tools is selected, set `DEVELOPER_DIR` to the full Xcode installation's `Contents/Developer` directory.

The 1.0 API captures one Safari session through XCTest. The 0.5 release provides the legacy `VoiceOver` class and key commands. Install `@accesslint/voiceover-cli` for the `voiceover` executable.

## Development

Run these commands from the repository root with Bun 1.4.5.

    bun install
    bun run build:voiceover
    bun run test:voiceover
