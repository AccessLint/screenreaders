import { randomUUID } from 'node:crypto';
import type { VoiceOverApplicationSession, VoiceOverDesktopCommand } from '@accesslint/voiceover';
import { expect, test as voiceOverTest } from '@accesslint/voiceover-playwright';
import type { TestInfo } from '@playwright/test';
import { checkAnnouncement, isAutomationOverlay } from '../../fixtures/aria-at/announcement.js';
import {
  type CheckboxPage,
  type CheckboxStart,
  withCheckboxPage,
} from '../../fixtures/aria-at/checkbox-page.js';
import { withScreenRecording } from '../../fixtures/screen-recording.js';

const title = 'Checkbox Example (Two State)';
const checkbox = 'Lettuce';
const startingControl: Record<CheckboxStart, string> = {
  before: 'Navigate forwards from here',
  after: 'Navigate backwards from here',
  lettuce: checkbox,
};

const test = voiceOverTest.extend<{ checkboxPage: CheckboxPage }>({
  checkboxPage: ({ fixtureMarkup }, use) => withCheckboxPage(fixtureMarkup, use),
  fixtureURL: ({ checkboxPage }, use) => use(checkboxPage.url),
  safariApp: async ({ safariApp }, use) => {
    const movie = process.env.ACCESSLINT_SCREEN_RECORDING;

    if (movie) {
      await withScreenRecording(movie, () => use(safariApp));
    } else {
      await use(safariApp);
    }
  },
});

test.use({ safariWindowTitle: title });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

const navigationCases = [
  { id: 'navForwardsToNotCheckedCheckbox', start: 'before', checked: false },
  { id: 'navBackToNotCheckedCheckbox', start: 'after', checked: false },
  { id: 'navForwardsToCheckedCheckbox', start: 'before', checked: true },
  { id: 'navBackToCheckedCheckbox', start: 'after', checked: true },
] as const;

type CheckboxCase = {
  id: string;
  start: CheckboxStart;
  checked: boolean;
  action: 'tab' | 'shift-tab' | 'vo-activate';
};

test('announces the six ARIA-AT checkbox cases in Safari', async ({
  safariApp,
  checkboxPage,
}, testInfo) => {
  for (const { id, start, checked } of navigationCases) {
    const key = start === 'before' ? 'Tab' : 'Shift+Tab';
    const state = checked ? 'checked' : 'not checked';

    await test.step(`${id}: ${key} announces the ${state} checkbox`, async () => {
      await runCase(safariApp, checkboxPage, testInfo, {
        id,
        start,
        checked,
        action: start === 'before' ? 'tab' : 'shift-tab',
      });
    });
  }

  for (const { id, checked } of [
    { id: 'operateNotCheckedCheckbox', checked: false },
    { id: 'operateCheckedCheckbox', checked: true },
  ]) {
    const state = checked ? 'not checked' : 'checked';
    await test.step(`${id}: VO+Space announces the change to ${state}`, async () => {
      await runCase(safariApp, checkboxPage, testInfo, {
        id,
        start: 'lettuce',
        checked,
        action: 'vo-activate',
      });
    });
  }
});

function reportsChecked(phrase: string) {
  if (/\b(?:not checked|unchecked)\b/i.test(phrase)) {
    return false;
  }

  if (/\bchecked\b/i.test(phrase)) {
    return true;
  }
}

async function runCase(
  voiceover: VoiceOverApplicationSession,
  page: CheckboxPage,
  testInfo: TestInfo,
  { id, start, checked, action }: CheckboxCase,
) {
  for (const attempt of [1, 2]) {
    const name = `${id} attempt ${attempt}`;
    const interrupted = await test.step(`Attempt ${attempt}`, async () => {
      await page.reset(checked, start);

      if (!(await confirmStartingFocus(voiceover, testInfo, name, startingControl[start]))) {
        return true;
      }

      const receipt = await recordCommand(voiceover, testInfo, `${name}: ${action}`, {
        kind: 'act',
        action,
        observationMs: 3500,
      });
      if (!('actionStatus' in receipt) || receipt.actionStatus !== 'sent') {
        throw new Error(`${name}: ${action} was not confirmed. ${JSON.stringify(receipt)}`);
      }

      const result = checkAnnouncement(receipt, ({ phrase, voiceOverCursor }) =>
        action === 'vo-activate'
          ? voiceOverCursor.includes(checkbox) &&
            phrase !== receipt.baseline?.phrase &&
            reportsChecked(phrase) === !checked
          : phrase.includes(checkbox) &&
            /\bcheck\s*box\b/i.test(phrase) &&
            reportsChecked(phrase) === checked,
      );

      if (result === 'interrupted') {
        return true;
      }

      if (receipt.outcome !== 'observed') {
        throw new Error(`${name}: ${action} observation failed. ${JSON.stringify(receipt)}`);
      }

      expect.soft(result, JSON.stringify(receipt)).toBe('matched');

      return false;
    });

    if (!interrupted) {
      return;
    }
  }

  throw new Error(`${id}: Automation Running interrupted both attempts.`);
}

async function confirmStartingFocus(
  voiceover: VoiceOverApplicationSession,
  testInfo: TestInfo,
  name: string,
  label: string,
) {
  const focus = await recordCommand(voiceover, testInfo, `${name}: starting focus`, {
    kind: 'observe',
  });
  let sample = 'observation' in focus ? focus.observation : undefined;

  if (isAutomationOverlay(sample)) {
    const recovery = await recordCommand(voiceover, testInfo, `${name}: XCTest focus recovery`, {
      kind: 'act',
      action: 'vo-to-keyboard',
      observationMs: 5000,
    });
    if (!('actionStatus' in recovery) || recovery.actionStatus !== 'sent') {
      throw new Error(`${name}: focus recovery was not confirmed. ${JSON.stringify(recovery)}`);
    }

    sample = recovery.after;
    if (isAutomationOverlay(sample ?? recovery.baseline)) {
      return false;
    }

    if (recovery.outcome !== 'observed') {
      throw new Error(`${name}: focus recovery observation failed. ${JSON.stringify(recovery)}`);
    }
  }

  expect(sample, `${name}: expected both cursors on ${label}`).toMatchObject({
    voiceOverCursor: expect.stringContaining(label),
    keyboardCursor: expect.stringContaining(label),
  });

  return true;
}

async function recordCommand(
  voiceover: VoiceOverApplicationSession,
  testInfo: TestInfo,
  name: string,
  command: VoiceOverDesktopCommand,
) {
  const receipt = await voiceover.run({ id: randomUUID(), command });

  await testInfo.attach(name, {
    body: JSON.stringify(receipt, null, 2),
    contentType: 'application/json',
  });

  return receipt;
}
