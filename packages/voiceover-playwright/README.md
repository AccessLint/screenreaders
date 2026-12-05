# AccessLint VoiceOver for Playwright

Use `@accesslint/voiceover-playwright` alongside `@playwright/test`. Its `test` export includes a `captureVoiceOver` fixture.

```ts
import { expect, test } from '@accesslint/voiceover-playwright';

test('announces the page heading', async ({ captureVoiceOver }) => {
  test.setTimeout(300_000);
  const { utterances } = await captureVoiceOver('https://example.com');
  expect(utterances.join('\n')).toContain('Example Domain');
});
```

Run VoiceOver tests with one worker on a logged-in Mac. The fixture opens its own Safari session and needs Safari closed before it starts. Run it in a dedicated Playwright project or test file when the rest of the suite uses browser fixtures. The native capture requirements are documented in the [VoiceOver package](https://github.com/AccessLint/screenreaders/tree/main/packages/voiceover).
