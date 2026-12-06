import type { VoiceOverTranscript } from '@accesslint/voiceover';
import { expect, test } from '@accesslint/voiceover-playwright';

test('exposes the VoiceOver capture fixture', async ({ captureVoiceOver }) => {
  const result: Promise<VoiceOverTranscript> = captureVoiceOver('relative-url');

  await expect(result).rejects.toThrow(/Provide an absolute HTTP or HTTPS URL/);
});
