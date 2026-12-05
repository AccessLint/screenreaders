# AccessLint VoiceOver

Capture a short transcript of VoiceOver speech from Safari on macOS. The desktop command requires an Apple silicon Mac with macOS 27 or later, Xcode 27 or later, Node.js 22 or later, and a logged-in graphical session. Close Safari before running it so the command can own the instance it launches.

    voiceover open https://example.com

Standard output contains a JSON object with the requested URL, the VoiceOver utterances captured during the session, and verification that VoiceOver returned to its initial enabled state. The transcript can include Safari chrome and startup announcements. Safari may follow redirects. Automatic container navigation recognizes English VoiceOver announcements.

The command returns a nonzero exit status when it cannot capture speech or verify cleanup. On failure, it reports the location of the Xcode log and result bundle. If a failed run attempted to enable VoiceOver and lost XCTest before verifying restoration, it keeps the desktop lock. After confirming the recorded PID and its XCTest runner have exited and VoiceOver is back in its prior state, remove the reported lock directory. If Xcode is installed but Command Line Tools is selected, set `DEVELOPER_DIR` to the full Xcode installation's `Contents/Developer` directory.

## Development

Install dependencies with Bun from the repository root.

    bun install
    bun run test:voiceover

The unit tests cover command arguments and how the CLI reads XCTest output. To run the command from a checkout, build it first.

    cd packages/voiceover
    bun run build
    npx . open https://example.com

`npm pack` builds the JavaScript executable with Bun before creating the tarball. The packed CLI runs with Node.js 22 or later and can be used on a machine without Bun.

    npx --package ./accesslint-voiceover-1.0.0.tgz voiceover open https://example.com
