import { randomUUID } from 'node:crypto';
import {
  type VoiceOverActionLabel,
  type VoiceOverApplicationSession,
  type VoiceOverDesktopCommand,
  voiceOverActions,
} from '@accesslint/voiceover';
import { expect, test } from '@accesslint/voiceover-playwright';
import { checkAnnouncement, type CursorSample, isAutomationOverlay } from './announcement.js';
import { withAriaAtPage } from './aria-at-page.js';

export type SafariSession = {
  run(request: {
    id: string;
    command: VoiceOverDesktopCommand;
  }): ReturnType<VoiceOverApplicationSession['run']>;
};

export type AnnouncementMatcher = (sample: CursorSample, baseline?: CursorSample) => boolean;

type Key = Exclude<VoiceOverActionLabel, 'Type test text'>;
type TabKey = 'Tab' | 'Shift+Tab';
type SafariSteps = {
  tabTo(label: string, key?: TabKey): Promise<void>;
  press(key: Key, matches?: AnnouncementMatcher): Promise<void>;
};

class AutomationOverlayInterruption extends Error {}

export function createSafariScenario(
  withSession: (body: (session: SafariSession) => Promise<void>) => Promise<void>,
) {
  return {
    async context(body: (steps: SafariSteps) => Promise<void>) {
      async function runAttempt(name: string) {
        return test.step(name, async () => {
          try {
            await withSession(async (session) => {
              let asserted = false;

              await body({
                tabTo: (label, key) => tabTo(session, label, key),
                async press(key, matches) {
                  await press(session, key, matches);
                  asserted ||= matches !== undefined;
                },
              });

              if (!asserted) {
                throw new Error('Await at least one press() with an announcement matcher.');
              }
            });

            return true;
          } catch (error) {
            if (error instanceof AutomationOverlayInterruption) {
              return false;
            }

            throw error;
          }
        });
      }

      if (await runAttempt('Attempt 1')) {
        return;
      }

      if (!(await runAttempt('Attempt 2'))) {
        throw new Error('Automation Running interrupted both attempts.');
      }
    },
  };
}

export const safariTest = test.extend<{
  ariaAtPlan: string | undefined;
  safari: ReturnType<typeof createSafariScenario>;
}>({
  ariaAtPlan: [undefined, { option: true }],
  fixtureURL: ({ ariaAtPlan }, use) => {
    if (!ariaAtPlan) {
      throw new Error('Set ariaAtPlan to the name of an ARIA-AT fixture.');
    }

    return withAriaAtPage(ariaAtPlan, use);
  },
  safari: ({ safariAppContext }, use) => use(createSafariScenario(safariAppContext)),
});

async function tabTo(session: SafariSession, label: string, key: TabKey = 'Tab') {
  await test.step(`${key} to ${label}`, async () => {
    let focus = await observeFocus(session);

    for (let count = 0; count < 16 && !hasFocus(focus, label); count++) {
      focus = await press(session, key);
    }

    expect(focus, `Expected both cursors on ${label}`).toMatchObject({
      voiceOverCursor: expect.stringContaining(label),
      keyboardCursor: expect.stringContaining(label),
    });
  });
}

function hasFocus(sample: CursorSample | undefined, label: string) {
  return sample?.voiceOverCursor.includes(label) && sample.keyboardCursor.includes(label);
}

async function press(session: SafariSession, key: Key, matches?: AnnouncementMatcher) {
  const receipt = await session.run({
    id: randomUUID(),
    command: {
      kind: 'act',
      action: voiceOverActions[key],
      observationMs: matches ? 3500 : 1000,
    },
  });

  if (!('actionStatus' in receipt) || receipt.actionStatus !== 'sent') {
    throw new Error(`${key} was not confirmed. ${JSON.stringify(receipt)}`);
  }

  const result = checkAnnouncement(
    receipt,
    (sample) =>
      sample.phrase !== receipt.baseline?.phrase && (matches?.(sample, receipt.baseline) ?? false),
  );

  if (result === 'interrupted') {
    throw new AutomationOverlayInterruption();
  }

  if (receipt.outcome !== 'observed') {
    throw new Error(`${key} observation failed. ${JSON.stringify(receipt)}`);
  }

  if (matches) {
    expect(result, JSON.stringify(receipt)).toBe('matched');
  }

  return receipt.after;
}

async function observeFocus(session: SafariSession) {
  const focus = await session.run({ id: randomUUID(), command: { kind: 'observe' } });
  const sample = 'observation' in focus ? focus.observation : undefined;

  if (!sample) {
    throw new Error(`Focus observation failed. ${JSON.stringify(focus)}`);
  }

  if (!isAutomationOverlay(sample)) {
    return sample;
  }

  const recovery = await session.run({
    id: randomUUID(),
    command: { kind: 'act', action: 'vo-to-keyboard', observationMs: 5000 },
  });

  if (!('actionStatus' in recovery) || recovery.actionStatus !== 'sent') {
    throw new Error(`Focus recovery was not confirmed. ${JSON.stringify(recovery)}`);
  }

  if (isAutomationOverlay(recovery.after ?? recovery.baseline)) {
    throw new AutomationOverlayInterruption();
  }

  if (recovery.outcome !== 'observed') {
    throw new Error(`Focus recovery observation failed. ${JSON.stringify(recovery)}`);
  }

  return recovery.after;
}
