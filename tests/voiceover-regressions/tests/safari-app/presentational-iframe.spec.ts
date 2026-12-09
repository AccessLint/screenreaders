import type {
  VoiceOverApplicationSession,
  VoiceOverDesktopCommandReceipt,
} from '@accesslint/voiceover';
import { expect, pressTab, test } from '@accesslint/voiceover-playwright';
import type { TestInfo } from '@playwright/test';

const title = 'Nested content test';
const before = 'Start of the journey';

function nestedFrame(title: string, button: string, presentational: boolean) {
  const inner = `<!doctype html><title>${title} content</title><button>${button}</button>`;
  const middle = `<!doctype html><title>${title}</title>
    <iframe title="${title} content" srcdoc="${escapeAttribute(inner)}"></iframe>`;

  return `<iframe ${presentational ? 'role="presentation"' : `title="${title}"`} srcdoc="${escapeAttribute(middle)}"></iframe>`;
}

function escapeAttribute(markup: string) {
  return markup.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

// https://bugs.webkit.org/show_bug.cgi?id=327457
for (const { frame, section, label } of [
  { frame: 'ordinary', section: 'Reference section', label: 'Review the order' },
  { frame: 'presentational', section: 'Delivery section', label: 'Confirm the delivery' },
]) {
  test.describe(`${frame} iframe`, () => {
    test.use({
      fixtureMarkup: `<!doctype html><html lang="en"><title>${title}</title>
        <h1 tabindex="-1" autofocus>Nested content</h1>
        <button>${before}</button>
        ${nestedFrame(section, label, frame === 'presentational')}
      </html>`,
      safariWindowTitle: title,
    });
    test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

    test('Tab focuses the nested button and VoiceOver announces it', async ({
      safariApp,
    }, testInfo) => {
      const startingReceipt = await pressTab(safariApp, { target: before });
      await attachReceipt(testInfo, `Tab to ${before}`, startingReceipt);

      const entry = await tabIntoFrame(safariApp, testInfo);
      const frameLabel = `${section} content frame`;
      const stoppedOnFrame =
        entry.after?.keyboardCursor.includes(frameLabel) ||
        (entry.after?.keyboardCursor === 'scroll area' &&
          entry.after.voiceOverCursor.includes(frameLabel));
      const receipt = stoppedOnFrame ? await pressTab(safariApp, { target: label }) : entry;
      if (stoppedOnFrame) {
        await attachReceipt(testInfo, `Tab from the frame to ${label}`, receipt);
      }

      expect(receipt, JSON.stringify(receipt)).toMatchObject({
        after: {
          keyboardCursor: expect.stringContaining(label),
          voiceOverCursor: expect.stringContaining(label),
        },
        samples: expect.arrayContaining([
          expect.objectContaining({
            keyboardCursor: expect.stringContaining(label),
            voiceOverCursor: expect.stringContaining(label),
            phrase: expect.stringContaining(label),
          }),
        ]),
      });
    });
  });
}

async function tabIntoFrame(voiceover: VoiceOverApplicationSession, testInfo: TestInfo) {
  const receipt = await voiceover.run({
    id: 'tab-into-frame',
    command: { kind: 'act', action: 'tab', observationMs: 5000 },
  });

  await testInfo.attach('Tab into the frame', {
    body: JSON.stringify(receipt, null, 2),
    contentType: 'application/json',
  });

  if (
    receipt.outcome !== 'observed' ||
    !('actionStatus' in receipt) ||
    receipt.actionStatus !== 'sent'
  ) {
    throw new Error(`Could not send Tab into the frame: ${JSON.stringify(receipt)}`);
  }

  return receipt;
}

async function attachReceipt(
  testInfo: TestInfo,
  name: string,
  receipt: VoiceOverDesktopCommandReceipt,
) {
  await testInfo.attach(name, {
    body: JSON.stringify(receipt, null, 2),
    contentType: 'application/json',
  });
}
