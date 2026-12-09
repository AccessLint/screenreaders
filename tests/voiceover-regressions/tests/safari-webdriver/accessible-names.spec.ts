import type { VoiceOverSession } from '@accesslint/voiceover';
import { collectAnnouncements, expect, test } from '@accesslint/voiceover-playwright';
import type { TestInfo } from '@playwright/test';

const finish = 'End of form preview';

test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');
test.describe.configure({ timeout: 180_000 });

test.describe('form control label references', () => {
  const control = 'Include archived orders';
  const checkboxLabel = 'Include pending orders';
  const checkboxValue = 'pending-order-code';
  const radioLabel = 'Show open orders';
  const radioValue = 'open-order-code';

  // https://bugs.webkit.org/show_bug.cgi?id=284774
  test.use({
    fixtureMarkup: `<!doctype html>
      <html lang="en">
        <title>Checkbox reference</title>
        <body>
          <h1 tabindex="-1" autofocus>Order filters</h1>
          <button aria-labelledby="archived">Toggle archive filter</button>
          <input type="checkbox" id="archived" value="archived-order-code" aria-label="${control}">
          <button aria-labelledby="pending">Toggle pending filter</button>
          <input type="checkbox" id="pending" value="${checkboxValue}">
          <label for="pending">${checkboxLabel}</label>
          <button aria-labelledby="open">Toggle open filter</button>
          <input type="radio" id="open" value="${radioValue}">
          <label for="open">${radioLabel}</label>
          <h2>${finish}</h2>
        </body>
      </html>`,
  });

  test('announces checkbox and radio labels as the referring button names', async ({
    voiceover,
  }, testInfo) => {
    const { buttons, transcript } = await readButtons(voiceover, testInfo);

    expect(buttons, transcript).toContainEqual(expect.stringContaining(control));
    expect(buttons, transcript).toContainEqual(expect.stringContaining(checkboxLabel));
    expect(buttons, transcript).toContainEqual(expect.stringContaining(radioLabel));
    expect(buttons.join('\n'), transcript).not.toContain(checkboxValue);
    expect(buttons.join('\n'), transcript).not.toContain(radioValue);
  });
});

test.describe('shadow label reference', () => {
  const control = 'Review billing';
  const label = 'Review shipping';
  const unrelated = 'Review notifications';

  // https://bugs.webkit.org/show_bug.cgi?id=275222
  test.use({
    fixtureMarkup: `<!doctype html>
      <html lang="en">
        <title>Shadow label reference</title>
        <body>
          <h1 tabindex="-1" autofocus>Checkout previews</h1>
          <button aria-labelledby="billing">Open billing preview</button>
          <button aria-labelledby="shipping">Open shipping preview</button>
          <div id="billing">${control}</div>
          <div id="shipping" style="display: contents">
            <template shadowrootmode="open"><div>${label}</div></template>
          </div>
          <div style="display: contents">
            <template shadowrootmode="open"><div>${unrelated}</div></template>
          </div>
          <h2>${finish}</h2>
        </body>
      </html>`,
  });

  test('announces the button name from the display contents shadow host', async ({
    voiceover,
  }, testInfo) => {
    const { buttons, transcript } = await readButtons(voiceover, testInfo);

    expect(buttons, transcript).toContainEqual(expect.stringContaining(control));
    expect(buttons, transcript).toContainEqual(expect.stringContaining(label));
    expect(buttons.join('\n'), transcript).not.toContain(unrelated);
  });
});

async function readButtons(voiceover: VoiceOverSession, testInfo: TestInfo) {
  const entered = new Set<string>();
  let lastSpeech: string | null | undefined;
  let repeats = 0;
  const speech = await collectAnnouncements(voiceover, {
    maxMoves: 24,
    next(announcement) {
      if (announcement?.includes(finish)) {
        return;
      }

      repeats = announcement === lastSpeech ? repeats + 1 : 0;
      lastSpeech = announcement;

      if (repeats >= 4) {
        return;
      }

      // Exit text interaction or a repeated Safari automation announcement.
      if (repeats === 2 || /\bin heading\b/i.test(announcement ?? '')) {
        return 'out';
      }

      if (
        announcement &&
        /\bwindow\b/i.test(announcement) &&
        !/\b(?:web area|web content|heading|button)\b/i.test(announcement) &&
        !entered.has(announcement)
      ) {
        entered.add(announcement);

        return 'in';
      }

      return 'forward';
    },
  });
  const transcript = speech.join('\n');
  await testInfo.attach('VoiceOver transcript', { body: transcript, contentType: 'text/plain' });
  expect(transcript).toContain(finish);

  const buttons = speech.filter(
    (announcement) => /\bbutton\b/i.test(announcement) && !/\bradio button\b/i.test(announcement),
  );

  return { buttons, transcript };
}
