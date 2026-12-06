# Auto-VO

> **Deprecated.** Use [`@accesslint/voiceover`](../voiceover/README.md) directly.

`@accesslint/auto-vo` is a legacy macOS CLI and Node.js module that runs VoiceOver against a page in Playwright WebKit.

## Setup

1. In VoiceOver Utility, enable **Allow VoiceOver to be controlled with AppleScript**.
2. In macOS privacy settings, grant your terminal app **Accessibility** access.
3. When macOS prompts you, allow your terminal app to control VoiceOver. You can manage this permission under **Automation** in macOS privacy settings.
4. If the Dictation shortcut interferes, disable it in keyboard settings.

[Automation settings screenshot](https://user-images.githubusercontent.com/108163/124667291-32d48980-de7d-11eb-9b72-ce2c3fa83352.png) · [VoiceOver Utility screenshot](https://user-images.githubusercontent.com/108163/124667336-44b62c80-de7d-11eb-913d-435f9ea50001.png)

## CLI

The CLI opens the page, advances the VoiceOver cursor, and prints speech to standard output.

```sh
npx @accesslint/auto-vo --url https://example.com --limit 5 --until 'Example'
```

| Option | Behavior |
| --- | --- |
| `--url <url>` | Page to open. |
| `--limit <number>` | Maximum number of cursor moves. Defaults to 10. |
| `--until <pattern>` | Stop early when a phrase matches this case-insensitive regular expression. The move limit still applies. Without a pattern, the first nonempty phrase matches. |
| `--quiet` | Disable speech logging. |

## Node.js

Call `run()` with the same options as the CLI.

```js
const { run } = require('@accesslint/auto-vo');

run({ url: 'https://example.com', limit: 5, until: 'Example' });
```

The module uses the [VoiceOver 0.5 API](https://github.com/AccessLint/screenreaders/blob/077d1bff9804cb52e7d1be20da4df19fa029a0d9/packages/voiceover/README.md#nodejs).
