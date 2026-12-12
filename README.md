# AccessLint screen reader automation

Test websites with macOS VoiceOver from TypeScript, Playwright, or Vitest. The SDK starts XCTest directly on the test Mac.

| Package | Use it to |
| --- | --- |
| [`@accesslint/voiceover`](packages/voiceover/README.md) | Navigate Safari or a foreground macOS app with VoiceOver and read its speech from TypeScript. |
| [`@accesslint/voiceover-playwright`](packages/voiceover-playwright/README.md) | Run a VoiceOver session in a Playwright test. |
| [`@accesslint/voiceover-vitest`](packages/voiceover-vitest/README.md) | Run a VoiceOver session in a Vitest test. |

Keep the Safari automation window in the foreground during SDK-backed tests. The runner stops if that window loses focus.

## GitHub Actions examples

Run **VoiceOver ARIA-AT** from the **Actions** tab to exercise Safari with VoiceOver on a GitHub-hosted Apple silicon Mac. The job summary links to the screen recording. [ARIA-AT workflow](.github/workflows/voiceover-aria-at.yml)

## Development

From the repository root, install dependencies with Bun 1.4.5.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:voiceover
```

The test command builds the SDK and checks session handling and the native runner protocol. The **VoiceOver tests** workflow also checks packed packages and builds the native runner on macOS. [VoiceOver setup](packages/voiceover/README.md#requirements)

For live checks on a Mac, see the [WebKit regressions](tests/voiceover-regressions/README.md) and the [ARIA-AT suite](tests/voiceover-aria-at/README.md).

### Lint and build

- `bun run lint:ts` checks TypeScript formatting, Biome's recommended rules, and the repository's blank-line rules. `bun run format:ts` fixes blank lines before returns and between consecutive `if` statements.
- `bun run lint:swift` checks Swift with Xcode's `swift-format`. `bun run format:swift` applies Swift formatting. Select Xcode 27.2 with `xcode-select` or `DEVELOPER_DIR` to match CI.
- On macOS, `bun run lint` and `bun run format` run the corresponding checks or fixes for both languages. `bun run build:voiceover` runs both commands before compiling the VoiceOver packages.

After changing `biome-padding.jsonc`, run `bun run --bun biome-padding generate` to regenerate the rule in `.biome/`.
