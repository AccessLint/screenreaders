# AccessLint VoiceOver for Playwright

Use the `voiceover` fixture from `@accesslint/voiceover-playwright` to move the VoiceOver cursor and assert what it says. Import `test` and `expect` from the adapter in VoiceOver test files.

## Set up a VoiceOver project

Use a logged-in Mac desktop, enable Safari WebDriver, and run the VoiceOver project with one worker. Keep the Safari automation window in the foreground. The runner stops the session and starts cleanup if that window loses focus, even between commands. [Safari setup and system requirements](../voiceover/README.md#requirements)

Open VoiceOver Companion and load its SDK access grant in the shell that starts Playwright. [Companion setup](../voiceover/README.md#use-the-macos-companion-development-build)

Playwright Test can start your application with `webServer`. The fixture opens its own Safari automation window and uses `baseURL` as the starting page. Set `voiceoverURL` to an absolute URL or a path relative to `baseURL` to open a different page. Use the `voiceover` fixture to drive Safari. The adapter disables Playwright's `browser`, `context`, and `page` fixtures.

```ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    {
      name: 'voiceover',
      testMatch: '**/*.voiceover.spec.ts',
      use: { baseURL: 'http://127.0.0.1:4173' },
    },
  ],
});
```

Run the project with one worker.

```sh
npx playwright test --project=voiceover --workers=1
```

## Read speech and move the cursor

Save this example as `checkout.voiceover.spec.ts` within the project's test directory.

```ts
import { expect, test } from '@accesslint/voiceover-playwright';

test.use({ voiceoverURL: '/checkout' });

test('records VoiceOver speech during checkout navigation', async ({ voiceover }, testInfo) => {
  const initial = await voiceover.currentSpeech();
  const next = await voiceover.move('forward');

  expect(initial ?? next).not.toBeNull();
  await testInfo.attach('VoiceOver transcript', {
    body: JSON.stringify([initial, next], null, 2),
    contentType: 'application/json',
  });
});
```

Once the cursor reaches the item you're testing, use `expect(speech).toEqual(expect.stringContaining('Checkout'))` to assert what it says. If speech needs time to settle, call `move()` once outside the polling callback and use `expect.poll(() => voiceover.currentSpeech())` to sample it. The fixture closes Safari and restores VoiceOver after the test, including when an assertion fails or the test times out. [Playwright assertions](https://playwright.dev/docs/test-assertions) · [Playwright fixture lifecycle](https://playwright.dev/docs/test-fixtures)

## Serve inline HTML and collect announcements

Set `fixtureMarkup` to serve a test document on a loopback URL for the lifetime of the test. Both Safari fixtures use that URL as their base when markup is set. An absolute `voiceoverURL` selects its own destination, and a relative one resolves against the fixture URL or Playwright's `baseURL`. Request `fixtureURL` directly if the test also needs to fetch the document. Its value is `undefined` when markup is omitted.

```ts
import { collectAnnouncements, expect, test } from '@accesslint/voiceover-playwright';

test.use({
  fixtureMarkup: '<!doctype html><title>Checkout</title><h1>Review order</h1>',
});

test('announces the checkout heading', async ({ voiceover }) => {
  const transcript = await collectAnnouncements(voiceover, {
    maxMoves: 12,
    next(speech) {
      if (speech?.includes('Review order')) return undefined;
      if (speech && /\bwindow\b/i.test(speech) && !/\b(?:web content|web area|heading)\b/i.test(speech)) {
        return 'in';
      }

      return 'forward';
    },
  });

  expect(transcript.join('\n')).toContain('Review order');
});
```

`collectAnnouncements()` reads the current announcement first and then takes up to `maxMoves` cursor moves. It returns the nonempty announcements in order and throws if a command fails. Omit `next` to move forward, or return `undefined` from it to stop early.

## Use the regular Safari app

Use the `safariApp` fixture for pages that expose multiple web views, such as nested iframes. It opens the configured page in regular Safari and yields a VoiceOver application session. Set `safariWindowTitle` to also match a substring of the foreground window title. Run with one worker on a dedicated graphical Mac and quit Safari first so the fixture can own and close the process for the test.

```ts
import { expect, test } from '@accesslint/voiceover-playwright';

test.use({ voiceoverURL: '/checkout', safariWindowTitle: 'Checkout' });

test('attaches to the checkout window', async ({ safariApp }) => {
  expect((await safariApp.window()).windowTitle).toContain('Checkout');
});
```

Use `pressTab` to send one real keypress and check that both cursors report new, matching text. Give each control a distinct label. Set `target` to match that label when the keyboard and VoiceOver cursor descriptions include different context. The action receipt includes the initial and final cursor readings and the speech samples. Enable VoiceOver cursor tracking on the test Mac. [Apple’s cursor tracking guide](https://support.apple.com/guide/voiceover/vo15534/mac)

```ts
import { pressTab, test } from '@accesslint/voiceover-playwright';

test('VoiceOver follows focus through checkout', async ({ safariApp }) => {
  await pressTab(safariApp);
  await pressTab(safariApp, { target: 'Shipping address' });
  await pressTab(safariApp, { direction: 'backward', target: 'Contact email' });
});
```

## Run the package smoke test

From the packed test consumer on a graphical Mac with Safari automation enabled and an SDK access grant, run the live Safari smoke test. It reads the fixture headings in order and verifies cleanup for Safari and VoiceOver. To test another page, set `VOICEOVER_TEST_URL` to its absolute URL and `VOICEOVER_TEST_HEADING` to the heading VoiceOver should announce.

```sh
ACCESSLINT_SAFARI_LIVE=1 npx playwright test playwright/safari-live.spec.ts --workers=1
```

## Reproduce a WebKit VoiceOver navigation bug

The nested iframe test tabs to equivalent buttons under ordinary and presentational outer frames. It checks the keyboard focus, VoiceOver cursor, and announcement for each button. It then tabs out of the iframe and returns with Shift+Tab. Quit Safari before running the test so it can open and close its own browser instance. [WebKit bug 327457](https://bugs.webkit.org/show_bug.cgi?id=327457)

```sh
ACCESSLINT_SAFARI_LIVE=1 npx playwright test playwright/presentational-iframe.spec.ts --workers=1
```

## Check VoiceOver button announcements

The accessible-name tests check two WebKit regressions on macOS Safari. A button named by a checkbox should use its label, and a button named by a `display: contents` shadow host should include the shadow text. [Checkbox label bug](https://bugs.webkit.org/show_bug.cgi?id=284774) · [Shadow label bug](https://bugs.webkit.org/show_bug.cgi?id=275222)

```sh
ACCESSLINT_SAFARI_LIVE=1 npx playwright test playwright/accessible-names.spec.ts --workers=1
```
