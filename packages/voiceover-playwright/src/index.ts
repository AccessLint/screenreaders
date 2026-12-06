import { type captureVoiceOver, withVoiceOver, type VoiceOverSession } from '@accesslint/voiceover';
import { useVoiceOverCapture } from '@accesslint/voiceover/fixture';
import { test as base } from '@playwright/test';

export { expect } from '@playwright/test';

type VoiceOverFixtures = {
  captureVoiceOver: typeof captureVoiceOver;
  voiceover: VoiceOverSession;
  voiceoverURL?: string;
};

function targetURL(baseURL: string | undefined, voiceoverURL: string | undefined): URL {
  const target = voiceoverURL ?? baseURL;

  if (!target) {
    throw new Error('Configure Playwright baseURL or provide an absolute voiceoverURL.');
  }

  const url = baseURL ? new URL(target, baseURL) : new URL(target);

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Provide an absolute HTTP or HTTPS URL without embedded credentials.');
  }

  return url;
}

export const test = base.extend<VoiceOverFixtures>({
  voiceoverURL: [undefined, { option: true }],

  browser: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern for fixture dependencies.
    async ({}, _use) => {
      throw new Error(
        'Use the voiceover fixture for Safari. The Playwright browser, context, and page fixtures require a Playwright browser.',
      );
    },
    { scope: 'worker' },
  ],

  voiceover: [
    async ({ baseURL, voiceoverURL }, use) => withVoiceOver(targetURL(baseURL, voiceoverURL), use),
    { timeout: 165_000 },
  ],

  captureVoiceOver: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern for fixture dependencies.
    async ({}, use) => useVoiceOverCapture(use),
    { timeout: 45_000 },
  ],
});
