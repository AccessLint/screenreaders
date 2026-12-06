# AccessLint VoiceOver CLI

Capture macOS VoiceOver speech in a headed Playwright WebKit window.

    npm install --save-dev @accesslint/voiceover-cli
    npx playwright install webkit
    npx voiceover open https://example.com

The command prints one JSON object with `url`, `utterances`, and `voiceOverRestored`. On failure it prints diagnostics to stderr and exits nonzero. It uses the [VoiceOver capture library](https://github.com/AccessLint/screenreaders/tree/main/packages/voiceover) and has the same macOS, Xcode, and graphical session requirements.

From a repository checkout, run these commands from the workspace root.

    bun install
    bun run build:voiceover
    npx playwright install webkit
    npm exec --workspace=@accesslint/voiceover-cli -- voiceover open https://example.com

The `voiceover` executable belongs to the CLI workspace.

## Desktop lock recovery

    voiceover lock status
    voiceover lock recover <run-id>

Status prints JSON with the run ID and diagnostics path when a lock exists. Use the ID from status to recover an interrupted run. Recovery checks the previous processes and the cleanup record before archiving the lock. If an interrupted run left VoiceOver or the SDK-owned WebKit browser running, restore the original desktop state in the same graphical session and retry. A lock with missing ownership or launch evidence remains in place.
