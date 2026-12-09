import { randomUUID } from 'node:crypto';
import { expect, test as voiceOverTest } from '@accesslint/voiceover-playwright';
import { type CheckboxPage, withCheckboxPage } from '../../fixtures/aria-at/checkbox-page.js';

const test = voiceOverTest.extend<{ checkboxPage: CheckboxPage }>({
  checkboxPage: ({ fixtureMarkup }, use) => withCheckboxPage(fixtureMarkup, use),
  fixtureURL: ({ checkboxPage }, use) => use(checkboxPage.url),
});

test.use({ safariWindowTitle: 'Checkbox Example (Two State)' });

test('restore the VoiceOver cursor from the automation overlay', async ({
  safariApp,
  checkboxPage,
}, testInfo) => {
  const isOverlay = (label?: string) => label?.includes('Automation Running') === true;
  const transport = process.env.ACCESSLINT_XCTEST_RECOVERY === '1' ? 'xctest' : 'system-events';

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await checkboxPage.reset(false);
    const tab = await safariApp.run({
      id: randomUUID(),
      command: { kind: 'act', action: 'tab', observationMs: 3500 },
    });
    const observation = await safariApp.run({
      id: randomUUID(),
      command: { kind: 'observe' },
    });
    const recovery = await safariApp.run({
      id: randomUUID(),
      command: { kind: 'act', action: 'vo-to-keyboard', observationMs: 5000 },
    });
    const followup = await safariApp.run({
      id: randomUUID(),
      command: { kind: 'observe' },
    });
    const evidence = { attempt, transport, tab, observation, recovery, followup };
    const report = JSON.stringify(evidence);
    console.log(report);

    await testInfo.attach(`recovery-${attempt}`, {
      body: report,
      contentType: 'application/json',
    });

    if (!('baseline' in recovery) || !isOverlay(recovery.baseline?.voiceOverCursor)) {
      continue;
    }

    expect(recovery, report).toMatchObject({
      outcome: 'observed',
      actionStatus: 'sent',
      after: {
        voiceOverCursor: expect.stringContaining('Lettuce'),
        keyboardCursor: expect.stringContaining('Lettuce'),
      },
    });

    return;
  }

  test.skip(true, 'No recovery attempt started with VoiceOver on the automation overlay.');
});
