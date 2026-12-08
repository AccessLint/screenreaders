import type { VoiceOverSession } from '@accesslint/voiceover';
import { expect, test as base } from '@accesslint/voiceover-playwright';
import { headings, withSafariFixture } from '../safari-fixture.ts';

const test = base.extend({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern for fixture dependencies.
  baseURL: async ({}, use) => {
    await withSafariFixture(use);
  },
});

test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('matches the Safari window, reads both headings, and restores VoiceOver', async ({
  voiceover,
}, testInfo) => {
  test.setTimeout(180_000);
  expect(voiceover.status().phase).toBe('ready');
  try {
    await hearHeadings(voiceover);
  } finally {
    const cleanup = await voiceover.close();

    await testInfo.attach('VoiceOver cleanup', {
      body: JSON.stringify(cleanup, null, 2),
      contentType: 'application/json',
    });

    expect.soft(cleanup).toMatchObject({
      status: 'verified',
      voiceover: 'restored',
      browser: 'closed',
    });
  }
});

async function hearHeadings(voiceover: VoiceOverSession) {
  const initial = await voiceover.run({ id: 'initial', command: { kind: 'read' } });
  expect(initial).toMatchObject({ outcome: 'completed', source: 'current-speech' });

  let utterance = initial.outcome === 'completed' ? initial.speech : null;
  const heard = new Set(headings.filter((heading) => utterance?.includes(heading)));
  let enteredWindow = false;
  let enteredWeb = false;

  for (let move = 0; move < 16 && (move === 0 || heard.size < headings.length); move++) {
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
    const heading = headings.find((text) => utterance?.includes(text));

    if (heading && !heard.has(heading)) {
      const current = await voiceover.currentSpeech();
      expect(current).toEqual(expect.stringContaining(heading));
      heard.add(heading);
    }
  }

  expect([...heard]).toEqual(headings);
}
