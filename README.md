# AccessLint screen reader automation

Test websites with macOS VoiceOver from Codex, Claude Code, TypeScript, Playwright, or Vitest. The SDK uses XCTest by default. VoiceOver MCP uses the prebuilt Apple Events observer and runs without Xcode.

| Package | Use it to |
| --- | --- |
| [VoiceOver MCP](packages/voiceover-mcp/README.md) | Ask Codex or Claude Code to navigate Safari in a local Tart VM or connect through AccessLint. |
| [`@accesslint/voiceover`](packages/voiceover/README.md) | Navigate Safari or a foreground macOS app with VoiceOver and read its speech from TypeScript. |
| [`@accesslint/voiceover-playwright`](packages/voiceover-playwright/README.md) | Run a VoiceOver session in a Playwright test. |
| [`@accesslint/voiceover-vitest`](packages/voiceover-vitest/README.md) | Run a VoiceOver session in a Vitest test. |

Keep the Safari automation window in the foreground during SDK-backed tests. The runner stops if that window loses focus.

## Test a local site with VoiceOver MCP

On an Apple silicon Mac, [prepare the Tart VM and connect your client](packages/voiceover-mcp/README.md#use-a-local-tart-vm-from-codex-or-claude-code) once. Start your development server on the Mac. With `voiceover-vm` 0.4.0 or later, run this in a separate terminal, replacing 3000 with your server’s port.

```sh
voiceover-vm forward 3000
```

Complete any SSH prompts for the guest’s `admin` account. Leave the terminal open and ask Codex or Claude Code to test the page.

> Open http://127.0.0.1:3000/ with VoiceOver. Read the first item, move forward once, then close the session and confirm cleanup.

Press Ctrl-C to [stop forwarding](packages/voiceover-mcp/README.md#test-a-development-server-on-your-mac). The VM stays running.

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
