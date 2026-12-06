# AccessLint VoiceOver for Playwright

Use `@accesslint/voiceover-playwright` alongside `@playwright/test`. Its `test` export includes the interactive `voiceover` fixture and the one-shot `captureVoiceOver` fixture.

## Interactive tests

Enable Safari WebDriver and run the VoiceOver project with one worker in a logged-in Mac desktop session. Playwright Test can start your application through `webServer`. The fixture opens its own Safari automation window. [Safari setup and native requirements](../voiceover/README.md)

```ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
  },
  projects: [{
    name: 'voiceover',
    testMatch: '**/*.voiceover.spec.ts',
    use: { baseURL: 'http://127.0.0.1:4173' },
  }],
});
```

Run it with `npx playwright test --project=voiceover --workers=1`. The `voiceover` fixture opens `baseURL` in Safari. Set `voiceoverURL` to an absolute URL or a path relative to `baseURL` to choose another target. Request `voiceover` for Safari tests. Playwright's `browser`, `context`, and `page` fixtures target Playwright-managed browsers.

```ts
import { expect, test } from '@accesslint/voiceover-playwright';

test.use({ voiceoverURL: '/checkout' });

test('captures checkout navigation', async ({ voiceover }, testInfo) => {
  const before = await voiceover.currentSpeech();
  const after = await voiceover.move('forward');
  expect([before, after].some((speech) => speech !== null)).toBe(true);

  await testInfo.attach('VoiceOver transcript', {
    body: JSON.stringify([before, after], null, 2),
    contentType: 'application/json',
  });
});
```

Use `expect(speech).toEqual(expect.stringContaining('Checkout'))` when the cursor has reached the item you want to verify. If speech can settle asynchronously, poll `voiceover.currentSpeech()` with `expect.poll()`. Await each `move()` once outside the polling callback so retries only sample speech. The fixture closes Safari and restores VoiceOver after the test, including when an assertion fails or the test times out. [Playwright assertions](https://playwright.dev/docs/test-assertions) · [Playwright fixture lifecycle](https://playwright.dev/docs/test-fixtures)

Keep the Safari automation window in the foreground during the test. Switching to another window or app interrupts the session and starts cleanup, even when the test is between VoiceOver commands.

To run the two-heading smoke test from the packed test consumer, use `ACCESSLINT_SAFARI_LIVE=1 npx playwright test playwright/safari-live.spec.ts --workers=1` on a graphical Mac with Safari automation enabled. The test checks speech order and the Safari and VoiceOver cleanup receipt.

## One-shot capture

```ts
import { expect, test } from '@accesslint/voiceover-playwright';

test('announces the page heading', async ({ captureVoiceOver }) => {
  test.setTimeout(300_000);
  const { utterances } = await captureVoiceOver('https://example.com');
  expect(utterances.join('\n')).toContain('Example Domain');
});
```

The native requirements are documented in the [VoiceOver package](https://github.com/AccessLint/screenreaders/tree/main/packages/voiceover).
