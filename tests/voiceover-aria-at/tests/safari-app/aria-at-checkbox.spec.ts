import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { VoiceOverApplicationSession } from '@accesslint/voiceover';
import { expect, test as voiceOverTest } from '@accesslint/voiceover-playwright';
import type { TestInfo } from '@playwright/test';
import { type CheckboxPage, withCheckboxPage } from '../../fixtures/aria-at/checkbox-page.js';
import { withScreenRecording } from '../../fixtures/screen-recording.js';

const title = 'Checkbox Example (Two State)';
const checkbox = 'Lettuce';
const fixture = readFileSync(
  new URL('../../fixtures/aria-at/checkbox.html', import.meta.url),
  'utf8',
);
type Position = 'before' | 'after' | 'lettuce';
const startingControl: Record<Position, string> = {
  before: 'Navigate forwards from here',
  after: 'Navigate backwards from here',
  lettuce: checkbox,
};

const test = voiceOverTest.extend<{ checkboxPage: CheckboxPage }>({
  checkboxPage: ({ fixtureMarkup }, use) => withCheckboxPage(fixtureMarkup ?? fixture, use),
  fixtureURL: ({ checkboxPage }, use) => use(checkboxPage.url),
  safariApp: ({ safariApp }, use, testInfo) => withScreenRecording(testInfo, () => use(safariApp)),
});

test.use({ safariWindowTitle: title });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

const navigationCases = [
  { id: 'navForwardsToNotCheckedCheckbox', start: 'before', checked: false },
  { id: 'navBackToNotCheckedCheckbox', start: 'after', checked: false },
  { id: 'navForwardsToCheckedCheckbox', start: 'before', checked: true },
  { id: 'navBackToCheckedCheckbox', start: 'after', checked: true },
] as const;

test('announces the six ARIA-AT checkbox cases in Safari', async ({
  safariApp,
  checkboxPage,
}, testInfo) => {
  for (const { id, start, checked } of navigationCases) {
    const key = start === 'before' ? 'Tab' : 'Shift+Tab';
    const state = checked ? 'checked' : 'not checked';

    await test.step(`${id}: ${key} announces the ${state} checkbox`, async () => {
      await checkboxPage.reset(checked);
      await expectStartingCursor(safariApp, testInfo, id, start);
      const receipt = await perform(
        safariApp,
        testInfo,
        `${id}: ${key}`,
        start === 'before' ? 'tab' : 'shift-tab',
      );

      expect
        .soft(
          receipt.samples?.some(
            ({ phrase }) =>
              phrase.includes(checkbox) &&
              /\bcheck\s*box\b/i.test(phrase) &&
              reportsChecked(phrase) === checked,
          ),
          JSON.stringify(receipt),
        )
        .toBe(true);
    });
  }

  for (const { id, checked } of [
    { id: 'operateNotCheckedCheckbox', checked: false },
    { id: 'operateCheckedCheckbox', checked: true },
  ]) {
    const state = checked ? 'not checked' : 'checked';
    await test.step(`${id}: VO+Space announces the change to ${state}`, async () => {
      await checkboxPage.reset(checked);
      await expectStartingCursor(safariApp, testInfo, id, 'lettuce');
      const receipt = await perform(safariApp, testInfo, `${id}: VO+Space`, 'vo-activate');

      expect
        .soft(
          receipt.samples?.some(
            ({ phrase, voiceOverCursor }) =>
              voiceOverCursor.includes(checkbox) &&
              phrase !== receipt.baseline?.phrase &&
              reportsChecked(phrase) === !checked,
          ),
          JSON.stringify(receipt),
        )
        .toBe(true);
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

async function expectStartingCursor(
  voiceover: VoiceOverApplicationSession,
  testInfo: TestInfo,
  scenario: string,
  start: Position,
) {
  const stops = ['before', 'lettuce', 'after'] as const;
  for (const stop of stops.slice(0, stops.indexOf(start) + 1)) {
    const label = startingControl[stop];
    const receipt = await perform(voiceover, testInfo, `${scenario}: Tab to ${label}`, 'tab');
    expect(receipt.after?.voiceOverCursor, JSON.stringify(receipt)).toContain(label);
  }
}

async function perform(
  voiceover: VoiceOverApplicationSession,
  testInfo: TestInfo,
  name: string,
  action: 'tab' | 'shift-tab' | 'vo-activate',
) {
  if (process.env.ARIA_AT_SCREEN_RECORDER) {
    console.log(`Sending keyboard action ${name}`);
  }

  const receipt = await voiceover.run({
    id: randomUUID(),
    command: { kind: 'act', action, observationMs: 3500 },
  });

  await testInfo.attach(name, {
    body: JSON.stringify(receipt, null, 2),
    contentType: 'application/json',
  });

  if (
    receipt.outcome !== 'observed' ||
    !('actionStatus' in receipt) ||
    receipt.actionStatus !== 'sent'
  ) {
    throw new Error(`${name} failed: ${JSON.stringify(receipt)}`);
  }

  if (
    receipt.baseline?.voiceOverCursor === 'Automation Running' ||
    receipt.after?.voiceOverCursor === 'Automation Running'
  ) {
    console.log('Automation Mode cursor observed', name, JSON.stringify(receipt));
    const recovery = await voiceover.run({
      id: randomUUID(),
      command: { kind: 'act', action: 'vo-to-keyboard', observationMs: 3500 },
    });
    console.log('VoiceOver cursor recovery attempt', name, JSON.stringify(recovery));
    await testInfo.attach('VoiceOver cursor recovery attempt', {
      body: JSON.stringify(recovery, null, 2),
      contentType: 'application/json',
    });
  }

  return receipt;
}
