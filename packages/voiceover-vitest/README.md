# AccessLint VoiceOver for Vitest

Use `@accesslint/voiceover-vitest` alongside Vitest in its Node environment. Its `test` export includes a `captureVoiceOver` fixture.

```ts
import { expect, test } from '@accesslint/voiceover-vitest';

test('announces the page heading', { timeout: 300_000 }, async ({ captureVoiceOver }) => {
  const { utterances } = await captureVoiceOver('https://example.com');
  expect(utterances.join('\n')).toContain('Example Domain');
});
```

Run VoiceOver tests serially on a logged-in Mac with `vitest run --maxWorkers=1`. The fixture opens and closes its own headed Playwright WebKit window. The native capture requirements are documented in the [VoiceOver package](https://github.com/AccessLint/screenreaders/tree/main/packages/voiceover).
