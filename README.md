# AccessLint screen reader automation

Test websites with macOS VoiceOver from [Codex or Claude Code](#voiceover-mcp), or automate tests in TypeScript, Playwright, or Vitest. The SDK uses XCTest by default. VoiceOver MCP uses Apple Events and a prebuilt observer, so the VM can run without Xcode.

| Package | Use it to |
| --- | --- |
| [`@accesslint/voiceover-mcp`](packages/voiceover-mcp/README.md) | Ask an MCP client to read and move the VoiceOver cursor in Safari on a local Tart VM or through AccessLint. |
| [`@accesslint/voiceover`](packages/voiceover/README.md) | Navigate Safari or a foreground macOS app with VoiceOver and read its speech from TypeScript. |
| [`@accesslint/voiceover-playwright`](packages/voiceover-playwright/README.md) | Run a VoiceOver session in a Playwright test. |
| [`@accesslint/voiceover-vitest`](packages/voiceover-vitest/README.md) | Run a VoiceOver session in a Vitest test. |

Keep the Safari automation window in the foreground during SDK-backed tests. The runner stops if that window loses focus.

## VoiceOver MCP

On an Apple silicon Mac that supports a macOS 27 guest, run these commands in an interactive terminal on your Mac to prepare a reusable Tart template.

```sh
brew install openai/tools/softnet openai/tools/tart accesslint/tap/voiceover-vm
voiceover-vm setup
```

With `voiceover-vm` 0.5.0 or later, setup installs `voiceover-mcp` and starts VoiceOver automatically. [Grant any missing permissions inside the VM](packages/voiceover-mcp/README.md#grant-permissions-in-the-vm). If macOS asks for a password inside the VM, the default is `admin`. Setup checks that the observer can read the VoiceOver cursor, then shuts down the template.

Once the template is ready, run this on your Mac to start and check the working VM.

```sh
voiceover-vm doctor
```

[Install VoiceOver in Tart for Codex or Claude Code](packages/voiceover-mcp/README.md#install-the-plugin) and start a new chat. The plugin runs `voiceover-vm mcp` on the host and connects to `voiceover-mcp stdio` in the guest. Local sessions need no AccessLint account. Give the agent any HTTP or HTTPS URL the VM can reach.

For [hosted MCP](packages/voiceover-mcp/README.md#use-the-hosted-mcp), enroll a separate Mac or VM with AccessLint and connect your client to `https://mcp.accesslint.com/mcp`. Hosted sessions use the exact URL approved during enrollment.

### Test a local site with VoiceOver MCP

Start your development server on the Mac. With `voiceover-vm` 0.4.0 or later, run this in a separate terminal, replacing 3000 with your server’s port.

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
