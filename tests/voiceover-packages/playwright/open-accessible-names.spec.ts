import type { VoiceOverDirection, VoiceOverSession } from '@accesslint/voiceover';
import { collectAnnouncements, expect, test } from '@accesslint/voiceover-playwright';

test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');
test.describe.configure({ timeout: 180_000 });

test.describe('fieldset legend changes', () => {
  const before = 'Product options';
  const original = 'Color Burgundy';
  const updated = 'Color Navy Blue';
  const option = 'Navy Blue';

  // https://bugs.webkit.org/show_bug.cgi?id=334369
  test.use({
    fixtureMarkup: `<!doctype html>
      <html lang="en">
        <title>Color choices</title>
        <body>
          <h1 tabindex="-1" autofocus>${before}</h1>
          <fieldset>
            <legend id="color-name">${original}</legend>
            <label><input type="radio" name="color" checked>Burgundy</label>
            <label><input type="radio" name="color" id="navy">${option}</label>
          </fieldset>
          <script>
            document.querySelector('#navy').addEventListener('change', () => {
              document.querySelector('#color-name').textContent = ${JSON.stringify(updated)};
            });
          </script>
        </body>
      </html>`,
  });

  test('announces the updated group name after leaving and re-entering the fieldset', async ({
    voiceover,
  }) => {
    await test.step('Find the original group and select Navy Blue', async () => {
      await moveTo(voiceover, (speech) => namesGroup(speech, original));
      await voiceover.move('in');
      await moveTo(
        voiceover,
        (speech) => speech.includes(option) && /\bradio button\b/i.test(speech),
      );

      const activation = await voiceover.run({
        id: 'select-navy',
        command: { kind: 'act', action: 'vo-activate', observationMs: 2500 },
      });
      expect(activation, JSON.stringify(activation)).toMatchObject({
        outcome: 'observed',
        actionStatus: 'sent',
        samples: expect.arrayContaining([
          expect.objectContaining({
            phrase: expect.stringMatching(/\bNavy Blue\b[,\s]+selected\b/i),
          }),
        ]),
      });
    });

    await test.step('Leave the fieldset and read its name again', async () => {
      await voiceover.move('out');
      await moveTo(
        voiceover,
        (speech) => speech.includes(before) && /\bheading\b/i.test(speech),
        'backward',
      );

      const group = await moveTo(
        voiceover,
        (speech) => namesGroup(speech, original) || namesGroup(speech, updated),
      );
      expect(group).toContain(updated);
      expect(group).not.toContain(original);
    });
  });
});

test.describe('display contents label references', () => {
  const boxLabel = 'Billing options';
  const textLabel = 'Shipping options';
  const childLabel = 'Delivery options';
  const sibling = 'Select every option';

  // https://bugs.webkit.org/show_bug.cgi?id=333307
  test.use({
    fixtureMarkup: `<!doctype html>
      <html lang="en">
        <title>Delivery settings</title>
        <body>
          <h1 tabindex="-1" autofocus>Order setup</h1>
          <div role="group" aria-labelledby="boxed">
            <div style="display: flex">
              <span id="boxed"><span>${boxLabel}</span></span>
              <div>${sibling}</div>
            </div>
            <div role="option">Invoice</div>
          </div>
          <div role="group" aria-labelledby="direct">
            <div style="display: flex">
              <span id="direct" style="display: contents">${textLabel}</span>
              <div>${sibling}</div>
            </div>
            <div role="option">Standard shipping</div>
          </div>
          <div role="group" aria-labelledby="nested">
            <div style="display: flex">
              <span id="nested" style="display: contents"><span>${childLabel}</span></span>
              <div>${sibling}</div>
            </div>
            <div role="option">Pickup</div>
          </div>
        </body>
      </html>`,
  });

  test('names each group from its label without including sibling text', async ({ voiceover }) => {
    for (const label of [boxLabel, textLabel, childLabel]) {
      await test.step(`Hear the group named ${label}`, async () => {
        const group = await moveTo(voiceover, (speech) => namesGroup(speech, label));
        expect(group).not.toContain(sibling);
      });
    }
  });
});

function namesGroup(speech: string, label: string) {
  return speech.includes(label) && /\bgroup\b/i.test(speech);
}

async function moveTo(
  voiceover: VoiceOverSession,
  matches: (speech: string) => boolean,
  direction: VoiceOverDirection = 'forward',
) {
  const entered = new Set<string>();
  const transcript = await collectAnnouncements(voiceover, {
    maxMoves: 16,
    next(speech) {
      if (speech && matches(speech)) {
        return;
      }

      if (
        direction === 'forward' &&
        speech &&
        /\b(?:window|web (?:area|content))\b/i.test(speech) &&
        !/\b(?:heading|group|radio button)\b/i.test(speech) &&
        !entered.has(speech)
      ) {
        entered.add(speech);

        return 'in';
      }

      return direction;
    },
  });
  const result = transcript.at(-1);
  if (!result || !matches(result)) {
    throw new Error(`VoiceOver did not reach the expected item.\n${transcript.join('\n')}`);
  }

  return result;
}
