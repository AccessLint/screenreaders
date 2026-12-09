# AccessLint screen reader automation

Test websites with macOS VoiceOver from TypeScript, a test runner, or a coding agent.

| Package | Use it to |
| --- | --- |
| [`@accesslint/voiceover`](packages/voiceover/README.md) | Navigate Safari or a foreground macOS app with VoiceOver and read its speech from TypeScript. |
| [`@accesslint/voiceover-playwright`](packages/voiceover-playwright/README.md) | Run a VoiceOver session in a Playwright test. |
| [`@accesslint/voiceover-vitest`](packages/voiceover-vitest/README.md) | Run a VoiceOver session in a Vitest test. |
| [VoiceOver Companion MCP](packages/voiceover-mcp/README.md) | Run scoped VoiceOver sessions through the AccessLint MCP connector. |

Keep the Safari automation window in the foreground during SDK-backed tests. The runner stops if that window loses focus.

## GitHub Actions examples

Run **VoiceOver examples** from the **Actions** tab to try the SDK, Playwright, and Vitest on GitHub-hosted Apple silicon Macs. Each job starts a local companion. The Playwright job opens the AccessLint demo in Safari and uploads `playwright-voiceover.mov` under **Artifacts**. [AccessLint demo](https://demo.accesslint.com/) · [Example workflow](.github/workflows/voiceover-examples.yml)

## Development

From the repository root, install dependencies with Bun 1.4.5.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:voiceover
```

The test command checks the SDK session lifecycle through the [companion engine](packages/voiceover-engine/README.md), the native runner protocol, and the hosted MCP session workflow. The **VoiceOver tests** workflow also checks packed packages. Run **VoiceOver examples** for live SDK, Playwright, and Vitest checks on a Mac desktop. [VoiceOver setup](packages/voiceover/README.md#requirements)

Run **VoiceOver regressions** for WebKit bug cases and **VoiceOver ARIA-AT** for the assistive technology compatibility cases. [WebKit regressions](tests/voiceover-regressions/README.md) · [ARIA-AT workflow](.github/workflows/voiceover-aria-at.yml)

### Lint and build

- `bun run lint:ts` checks TypeScript formatting, Biome's recommended rules, and the repository's blank-line rules. `bun run format:ts` fixes blank lines before returns and between consecutive `if` statements.
- `bun run lint:swift` checks Swift with Xcode's `swift-format`. `bun run format:swift` applies Swift formatting. Select Xcode 27.2 with `xcode-select` or `DEVELOPER_DIR` to match CI.
- On macOS, `bun run lint` and `bun run format` run the corresponding checks or fixes for both languages. `bun run build:voiceover` runs both commands before compiling the VoiceOver packages.

After changing `biome-padding.jsonc`, run `bun run --bun biome-padding generate` to regenerate the rule in `.biome/`.
