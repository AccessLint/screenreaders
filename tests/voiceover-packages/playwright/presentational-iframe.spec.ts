import { expect, test as base } from '@accesslint/voiceover-playwright';
import { withSafariFixture } from '../safari-fixture.ts';

const before = 'Start of the journey';
const control = 'Review the order';
const nested = 'Confirm the delivery';
const after = 'End of the journey';

function nestedFrame(title: string, button: string, presentational = false) {
  const inner = '&lt;!doctype html>&lt;button>' + button + '&lt;/button>';
  const middle = `<!doctype html><iframe title="${title} content" srcdoc="${inner}"></iframe>`;
  const srcdoc = middle.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

  return `<iframe ${presentational ? 'role="presentation"' : `title="${title}"`} srcdoc="${srcdoc}"></iframe>`;
}

// https://bugs.webkit.org/show_bug.cgi?id=327457
const fixture = `<!doctype html>
<html lang="en">
  <title>Nested content test</title>
  <body>
    <h1>${before}</h1>
    ${nestedFrame('Reference section', control)}
    ${nestedFrame('Delivery section', nested, true)}
    <h2>${after}</h2>
  </body>
</html>`;

const test = base.extend({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern for fixture dependencies.
  baseURL: async ({}, use) => {
    await withSafariFixture(use, fixture);
  },
});

test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('VoiceOver reaches content nested inside a presentational iframe', async ({ voiceover }) => {
  test.setTimeout(180_000);
  const expected = [before, control, nested, after];
  const heard = new Set<string>();
  const entered = new Set<string>();
  const transcript: string[] = [];
  let speech = await voiceover.currentSpeech();

  for (let move = 0; move < 32; move++) {
    if (speech && speech !== transcript.at(-1)) {
      transcript.push(speech);
      const label = expected.find((text) => speech?.includes(text));
      if (label) {
        heard.add(label);
      }
    }

    if (heard.has(after)) {
      break;
    }

    if (
      speech &&
      /\b(?:window|web area|web content|html content|i?frame)\b/i.test(speech) &&
      !entered.has(speech)
    ) {
      entered.add(speech);
      speech = await voiceover.move('in');
    } else {
      speech = await voiceover.move('forward');
    }
  }

  const announcements = transcript.join('\n');
  expect([...heard], announcements).toEqual(expect.arrayContaining([before, control, after]));
  expect([...heard], announcements).toEqual(expected);
});
