import assert from 'node:assert/strict';
import { withVoiceOver } from '@accesslint/voiceover';
import { withSafariFixture } from './safari-fixture.ts';

if (process.argv.length > 2) {
  console.error('Usage: node sdk-live.mts');
  process.exit(2);
}

await withSafariFixture(async (url) => {
  const speech = await withVoiceOver(url, async (session) => {
    const initial = await session.currentSpeech();
    const next = await session.move('forward');

    return { initial, next };
  });

  assert.ok(speech.initial?.trim() || speech.next?.trim(), 'Expected speech from VoiceOver');
});
