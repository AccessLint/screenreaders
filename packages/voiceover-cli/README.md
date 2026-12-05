# AccessLint VoiceOver CLI

Capture speech from one Safari session with macOS VoiceOver.

    npx @accesslint/voiceover-cli open https://example.com

The command prints one JSON object with `url`, `utterances`, and `voiceOverRestored`. On failure it prints diagnostics to stderr and exits nonzero. It uses the [VoiceOver capture library](https://github.com/AccessLint/screenreaders/tree/main/packages/voiceover) and has the same macOS, Xcode, and graphical session requirements.

From a repository checkout, run `bun install` and `bun run build:voiceover` from the root, then run `npx . open https://example.com` from the CLI package directory.
