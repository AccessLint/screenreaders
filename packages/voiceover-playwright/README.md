# AccessLint VoiceOver for Playwright

Use `@accesslint/voiceover-playwright` alongside `@playwright/test`. Its `test` export includes the interactive `voiceover` fixture and the one-shot `captureVoiceOver` fixture.

## Interactive tests

Run `npx playwright install webkit` to install the WebKit browser for your Playwright version. Configure a dedicated project and let Playwright start your application and headed browser. Use one worker in a logged-in Mac desktop session with other headed Playwright WebKit instances closed. [Playwright browser setup](https://playwright.dev/docs/browsers#webkit)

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
    use: { baseURL: 'http://127.0.0.1:4173', browserName: 'webkit', headless: false },
  }],
});
```

Run it with `npx playwright test --project=voiceover --workers=1`. Tests that request `voiceover` navigate the Playwright `page` to `baseURL` and attach to that window. Set `voiceoverURL` to an absolute URL or a path relative to `baseURL` to choose another target.

```ts
import { expect, test } from '@accesslint/voiceover-playwright';

test.use({ voiceoverURL: '/checkout' });

test('captures checkout navigation', async ({ page, voiceover }, testInfo) => {
  await expect(page).toHaveTitle(/Checkout/);
  const before = await voiceover.run({ id: 'start', command: { kind: 'read' } });
  const after = await voiceover.run({
    id: 'next',
    command: { kind: 'move', direction: 'forward' },
  });

  await testInfo.attach('VoiceOver transcript', {
    body: JSON.stringify([before, after], null, 2),
    contentType: 'application/json',
  });
  expect(after.outcome).toBe('completed');
});
```

Playwright owns the browser, context, page, and navigation. Keep the original page as the only open page and await browser and VoiceOver commands in sequence. The VoiceOver fixture has its own timeout and releases the desktop lease before Playwright disposes of the page. [Playwright fixture lifecycle](https://playwright.dev/docs/test-fixtures) · [Playwright web server](https://playwright.dev/docs/test-webserver) · [Test attachments](https://playwright.dev/docs/api/class-testinfo#test-info-attach)

To run the two-heading smoke test from the packed test consumer, use `ACCESSLINT_WEBKIT_LIVE=1 npx playwright test playwright/webkit-live.spec.ts --workers=1` on a dedicated graphical Mac. The test reports native window matching separately from speech and checks that Playwright can still query the page after VoiceOver closes.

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
