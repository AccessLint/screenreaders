import type { VoiceOverSession } from '@accesslint/voiceover';
import { collectAnnouncements, expect, test } from '@accesslint/voiceover-playwright';
import { headingMarkup, headings } from '../safari-fixture.ts';

const testURL = process.env.VOICEOVER_TEST_URL?.trim() || undefined;
const testHeading = process.env.VOICEOVER_TEST_HEADING?.trim() || undefined;

if (Boolean(testURL) !== Boolean(testHeading)) {
  throw new Error('Set VOICEOVER_TEST_URL and VOICEOVER_TEST_HEADING together.');
}

test.use({ voiceoverURL: testURL, fixtureMarkup: testURL ? undefined : headingMarkup });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('reads page headings in Safari and leaves VoiceOver running', async ({ voiceover }) => {
  test.setTimeout(180_000);
  expect(voiceover.status().phase).toBe('ready');
  try {
    await observeHeadings(voiceover, testHeading ? [testHeading] : headings);
  } finally {
    expect.soft(await voiceover.close()).toMatchObject({
      status: 'verified',
      voiceover: 'unchanged',
      browser: 'closed',
    });
  }
});

async function observeHeadings(voiceover: VoiceOverSession, expected: readonly string[]) {
  const observed = new Set<string>();
  let enteredWindow = false;
  let enteredWeb = false;

  const transcript = await collectAnnouncements(voiceover, {
    maxMoves: 16,
    async next(utterance) {
      const heading = expected.find((text) => utterance?.includes(text));

      if (heading && !observed.has(heading) && /\bheading\b/i.test(utterance ?? '')) {
        expect(await voiceover.currentSpeech()).toEqual(expect.stringContaining(heading));
        observed.add(heading);
      }

      if (observed.size === expected.length) {
        return;
      }

      const context = utterance?.toLowerCase() ?? '';

      if (!enteredWindow && context.includes('window')) {
        enteredWindow = true;

        return 'in';
      }

      if (!enteredWeb && (context.includes('web area') || context.includes('web content'))) {
        enteredWeb = true;

        return 'in';
      }

      return 'forward';
    },
  });

  expect([...observed], transcript.join('\n')).toEqual(expected);
}
