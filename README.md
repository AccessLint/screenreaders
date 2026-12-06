## Screen Reader automation

- [VoiceOver](packages/voiceover/README.md) provides a TypeScript API for capturing VoiceOver speech from headed Playwright WebKit on macOS
- [VoiceOver CLI](packages/voiceover-cli/README.md) runs `voiceover open <url>`
- [Playwright](packages/voiceover-playwright/README.md) and [Vitest](packages/voiceover-vitest/README.md) provide VoiceOver test fixtures
- [Auto-VO](packages/auto-vo/README.md) a convenience CLI for the legacy VoiceOver.js 0.5 API
- [VoiceOver Testing](https://github.com/AccessLint/voiceover-agent-skills) a Codex plugin for testing user journeys with VoiceOver on macOS

## Linting and formatting

Run `bun install --frozen-lockfile --ignore-scripts` from the workspace root.

- `bun run lint:ts` checks TypeScript formatting, Biome's recommended rules, and blank lines before returns and between consecutive `if` statements. `bun run format:ts` applies formatting and fixes missing blank lines.
- `bun run lint:swift` checks Swift with the Xcode toolchain's `swift-format`. `bun run format:swift` applies formatting. Select Xcode 27.2 with `xcode-select` or `DEVELOPER_DIR` to match CI.

`bun run lint` and `bun run format` run both languages on macOS. `bun run build:voiceover` formats and lints both languages before compiling the VoiceOver packages.

After editing `biome-padding.jsonc`, run `bun run --bun biome-padding generate` to regenerate the rule in `.biome/`.
