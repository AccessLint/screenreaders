import type { VoiceOverApplicationSession } from '@accesslint/voiceover';
import { expect, test } from '@accesslint/voiceover-playwright';

const title = 'Nested content test';
const before = 'Start of the journey';
const control = 'Review the order';
const nested = 'Confirm the delivery';
const after = 'End of the journey';

function nestedFrame(title: string, button: string, presentational = false) {
  const inner = `<!doctype html><title>${title} content</title><button>${button}</button>`;
  const middle = `<!doctype html><title>${title}</title>
    <iframe title="${title} content" srcdoc="${escapeAttribute(inner)}"></iframe>`;

  return `<iframe ${presentational ? 'role="presentation"' : `title="${title}"`} srcdoc="${escapeAttribute(middle)}"></iframe>`;
}

function escapeAttribute(markup: string) {
  return markup.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

// https://bugs.webkit.org/show_bug.cgi?id=327457
const fixture = `<!doctype html>
<html lang="en">
  <title>${title}</title>
  <body>
    <h1 tabindex="-1" autofocus>${before}</h1>
    ${nestedFrame('Reference section', control)}
    ${nestedFrame('Delivery section', nested, true)}
    <h2>${after}</h2>
  </body>
</html>`;

test.use({ fixtureMarkup: fixture, safariWindowTitle: title });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('VoiceOver announces both nested buttons as keyboard focus reaches them', async ({
  safariApp,
}) => {
  test.setTimeout(180_000);

  await test.step('Reach the button in the ordinary iframe', async () => {
    await expectFocusedButton(safariApp, 'control', control);
  });
  await test.step('Reach the button in the presentational iframe', async () => {
    await expectFocusedButton(safariApp, 'presentational', nested);
  });
});

async function expectFocusedButton(
  voiceover: VoiceOverApplicationSession,
  id: string,
  label: string,
) {
  const receipt = await voiceover.run({
    id,
    command: { kind: 'act', action: 'tab', expectedPhrase: label, observationMs: 5000 },
  });

  expect(receipt, JSON.stringify(receipt)).toMatchObject({
    outcome: 'observed',
    actionStatus: 'sent',
    samples: expect.arrayContaining([
      expect.objectContaining({
        keyboardCursor: expect.stringContaining(label),
        voiceOverCursor: expect.stringContaining(label),
        phrase: expect.stringContaining(label),
      }),
    ]),
  });
}
