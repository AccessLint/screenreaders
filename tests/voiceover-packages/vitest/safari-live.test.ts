import { expect, test } from '@accesslint/voiceover-vitest';
import { withSafariFixture } from '../safari-fixture.ts';

test.skipIf(process.env.ACCESSLINT_SAFARI_LIVE !== '1')(
  'reads VoiceOver speech in Safari',
  { timeout: 240_000 },
  async ({ withVoiceOver }) => {
    await withSafariFixture(async (url) => {
      await withVoiceOver(url, async (session) => {
        const initial = await session.currentSpeech();
        const next = await session.move('forward');

        expect(initial?.trim() || next?.trim()).toBeTruthy();
      });
    });
  },
);
