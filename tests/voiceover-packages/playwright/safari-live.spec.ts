import type { VoiceOverSession } from '@accesslint/voiceover';
import { expect, test as base } from '@accesslint/voiceover-playwright';
import { headings, withSafariFixture } from '../safari-fixture.ts';

const testURL = process.env.VOICEOVER_TEST_URL?.trim() || undefined;
const testHeading = process.env.VOICEOVER_TEST_HEADING?.trim() || undefined;

if (Boolean(testURL) !== Boolean(testHeading)) {
  throw new Error('Set VOICEOVER_TEST_URL and VOICEOVER_TEST_HEADING together.');
}

const test = testURL
  ? base
  : base.extend({
      // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern for fixture dependencies.
      baseURL: async ({}, use) => {
        await withSafariFixture(use);
      },
    });

test.use({ voiceoverURL: testURL });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('reads page headings in Safari and restores VoiceOver', async ({ voiceover }) => {
  test.setTimeout(180_000);
  expect(voiceover.status().phase).toBe('ready');
  try {
    await hearHeadings(voiceover, testHeading ? [testHeading] : headings);
  } finally {
    expect.soft(await voiceover.close()).toMatchObject({
      status: 'verified',
      voiceover: 'restored',
      browser: 'closed',
    });
  }
});

async function hearHeadings(voiceover: VoiceOverSession, expected: readonly string[]) {
  const initial = await voiceover.run({ id: 'initial', command: { kind: 'read' } });
  expect(initial).toMatchObject({ outcome: 'completed', source: 'current-speech' });

  let utterance = initial.outcome === 'completed' ? initial.speech : null;
  const heard = new Set<string>();
  let enteredWindow = false;
  let enteredWeb = false;

  for (let move = 0; ; move++) {
    const heading = expected.find((text) => utterance?.includes(text));
    if (heading && !heard.has(heading) && /\bheading\b/i.test(utterance ?? '')) {
      expect(await voiceover.currentSpeech()).toEqual(expect.stringContaining(heading));
      heard.add(heading);
    }

    if (heard.size === expected.length || move === 16) {
      break;
    }

    const context = utterance?.toLowerCase() ?? '';
    let direction: 'in' | 'forward' = 'forward';

    if (!enteredWindow && context.includes('window')) {
      enteredWindow = true;
      direction = 'in';
    } else if (!enteredWeb && (context.includes('web area') || context.includes('web content'))) {
      enteredWeb = true;
      direction = 'in';
    }

    const receipt = await voiceover.run({
      id: 'move-' + move,
      command: { kind: 'move', direction },
    });
    expect(receipt).toMatchObject({ outcome: 'completed', source: 'move-response' });

    utterance = receipt.outcome === 'completed' ? receipt.speech : null;
  }

  expect([...heard]).toEqual(expected);
}
