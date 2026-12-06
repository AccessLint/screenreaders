import {
  captureVoiceOver,
  withWebKitVoiceOver,
  type VoiceOverSession,
  type VoiceOverTranscript,
} from '@accesslint/voiceover';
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

  voiceover: [
    async ({ browserName, headless, page, baseURL, voiceoverURL }, use) => {
      if (browserName !== 'webkit' || headless) {
        throw new Error(
          'Configure the Playwright VoiceOver project with browserName: "webkit" and headless: false.',
        );
      }

      await page.goto(targetURL(baseURL, voiceoverURL).href);
      await withWebKitVoiceOver(page, use);
    },
    { timeout: 165_000 },
  ],

  captureVoiceOver: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern for fixture dependencies.
    async ({}, use) => {
      const controller = new AbortController();
      const pending = new Set<Promise<VoiceOverTranscript>>();

      try {
        await use((url, { signal } = {}) => {
          const capture = captureVoiceOver(url, {
            signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
          });

          pending.add(capture);

          const settled = () => {
            pending.delete(capture);
          };
          void capture.then(settled, settled);

          return capture;
        });
      } finally {
        controller.abort();
        await Promise.allSettled(pending);
      }
    },
    { timeout: 45_000 },
  ],
});
