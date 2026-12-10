import {
  withVoiceOver,
  type VoiceOverApplicationSession,
  type VoiceOverSession,
} from '@accesslint/voiceover';
import { test as base } from '@playwright/test';
import { withFixtureURL } from './fixture-url';
import { withReceiptAttachments } from './receipt-attachments';
import { withSafariApp } from './safari';

export { expect } from '@playwright/test';
export { pressTab, type PressTabOptions } from './keyboard';
export { collectAnnouncements, type CollectAnnouncementsOptions } from './speech';

export type VoiceOverTestOptions = {
  voiceoverURL?: string;
  fixtureMarkup?: string;
  safariWindowTitle?: string;
};

type VoiceOverFixtures = VoiceOverTestOptions & {
  fixtureURL: string | undefined;
  voiceover: VoiceOverSession;
  safariApp: VoiceOverApplicationSession;
  safariAppContext: (
    body: (session: VoiceOverApplicationSession) => Promise<void>,
  ) => Promise<void>;
};

function targetURL(baseURL: string | undefined, voiceoverURL: string | undefined): URL {
  const target = voiceoverURL ?? baseURL;

  if (!target) {
    throw new Error('Configure Playwright baseURL, fixtureMarkup, or an absolute voiceoverURL.');
  }

  const url = baseURL ? new URL(target, baseURL) : new URL(target);

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Provide an absolute HTTP or HTTPS URL without embedded credentials.');
  }

  return url;
}

export const test = base.extend<VoiceOverFixtures>({
  voiceoverURL: [undefined, { option: true }],
  fixtureMarkup: [undefined, { option: true }],
  safariWindowTitle: [undefined, { option: true }],

  fixtureURL: async ({ fixtureMarkup }, use) => {
    if (fixtureMarkup === undefined) {
      await use(undefined);

      return;
    }

    await withFixtureURL(fixtureMarkup, use);
  },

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
    async ({ baseURL, fixtureURL, voiceoverURL }, use, testInfo) =>
      withVoiceOver(targetURL(fixtureURL ?? baseURL, voiceoverURL), (session) =>
        use(withReceiptAttachments(session, testInfo)),
      ),
    { timeout: 240_000 },
  ],

  safariAppContext: [
    async ({ baseURL, fixtureURL, voiceoverURL, safariWindowTitle }, use, testInfo) => {
      const url = targetURL(fixtureURL ?? baseURL, voiceoverURL);
      let active: Promise<void> | undefined;

      try {
        await use(async (body) => {
          if (active) {
            throw new Error('Finish the current Safari session before opening another.');
          }

          active = withSafariApp(url, safariWindowTitle, (session) =>
            body(withReceiptAttachments(session, testInfo)),
          );

          try {
            await active;
          } finally {
            active = undefined;
          }
        });
      } finally {
        await active?.catch(() => undefined);
      }
    },
    { timeout: 240_000 },
  ],

  safariApp: [({ safariAppContext }, use) => safariAppContext(use), { timeout: 240_000 }],
});
