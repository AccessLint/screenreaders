import { expect, test } from '@accesslint/voiceover-vitest';

test('the withVoiceOver fixture validates the URL before running the callback', async ({
  withVoiceOver,
}) => {
  const callback = () => {
    throw new Error('Unexpected VoiceOver session');
  };

  await expect(withVoiceOver('relative-url', callback)).rejects.toThrow(
    /Provide an absolute HTTP or HTTPS URL/,
  );
});
