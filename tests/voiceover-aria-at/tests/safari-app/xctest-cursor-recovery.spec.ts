import { randomUUID } from 'node:crypto';
import { expect, test as voiceOverTest } from '@accesslint/voiceover-playwright';
import { type CheckboxPage, withCheckboxPage } from '../../fixtures/aria-at/checkbox-page.js';

const test = voiceOverTest.extend<{ checkboxPage: CheckboxPage }>({
  checkboxPage: ({ fixtureMarkup }, use) => withCheckboxPage(fixtureMarkup, use),
  fixtureURL: ({ checkboxPage }, use) => use(checkboxPage.url),
});

test.use({ safariWindowTitle: 'Checkbox Example (Two State)' });

test('restore the VoiceOver cursor to the focused Safari link', async ({
  safariApp,
  checkboxPage,
}, testInfo) => {
  const link = 'Navigate forwards from here';
  const transport = process.env.ACCESSLINT_XCTEST_RECOVERY === '1' ? 'xctest' : 'system-events';
  const act = (action: 'probe-toggle-vo-tracking' | 'vo-next' | 'vo-to-keyboard') =>
    safariApp.run({
      id: randomUUID(),
      command: { kind: 'act', action, observationMs: action === 'vo-to-keyboard' ? 5000 : 2000 },
    });
  const record = async (scenario: string, input: unknown) => {
    const data = JSON.stringify({ scenario, transport, input });
    console.log(data);
    await testInfo.attach(scenario, { body: data, contentType: 'application/json' });

    return data;
  };
  const expected = {
    outcome: 'observed',
    actionStatus: 'sent',
    after: {
      voiceOverCursor: expect.stringContaining(link),
      keyboardCursor: expect.stringContaining(link),
    },
  };

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await checkboxPage.reset(false);
    const recovery = await act('vo-to-keyboard');
    const data = await record(`overlay-${attempt}`, recovery);

    if (
      'baseline' in recovery &&
      recovery.baseline?.voiceOverCursor.includes('Automation Running')
    ) {
      expect(recovery, data).toMatchObject(expected);

      return;
    }
  }

  const tracking = await act('probe-toggle-vo-tracking');
  expect(tracking, await record('toggle-tracking', tracking)).toMatchObject({
    actionStatus: 'sent',
  });

  try {
    await checkboxPage.reset(false);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const moved = await act('vo-next');
      await record(`move-${attempt}`, moved);
      const cursors = 'after' in moved ? moved.after : undefined;

      if (
        cursors?.keyboardCursor.includes(link) &&
        cursors.voiceOverCursor &&
        !cursors.voiceOverCursor.includes(link)
      ) {
        const recovery = await act('vo-to-keyboard');
        const data = await record('split-recovery', recovery);
        expect(recovery, data).toMatchObject({
          ...expected,
          baseline: {
            voiceOverCursor: expect.not.stringContaining(link),
            keyboardCursor: expect.stringContaining(link),
          },
        });

        return;
      }
    }

    throw new Error('Could not separate the VoiceOver cursor from keyboard focus.');
  } finally {
    await record('restore-tracking', await act('probe-toggle-vo-tracking'));
  }
});
