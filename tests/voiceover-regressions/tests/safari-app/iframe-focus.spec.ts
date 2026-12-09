import { once } from 'node:events';
import { appendFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, pressTab, test as voiceOverTest } from '@accesslint/voiceover-playwright';

const title = 'Cross-site iframe focus';
const before = 'Order number';
const first = 'Collection date';
const second = 'Delivery address';
const after = 'Contact number';

// Give each field the same identifying text in its name and value, since VoiceOver may
// report the field value as the text under the cursor.
function field(label: string) {
  return `<input type="button" aria-label="${label}" value="${label}">`;
}

const test = voiceOverTest.extend({
  // Use two hostnames as in WebKit's site-isolation test. Both are served on loopback.
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern for fixture dependencies.
  voiceoverURL: async ({}, use) => {
    const server = createServer((request, response) => {
      const { port } = server.address() as AddressInfo;

      switch (request.url) {
        case '/':
          response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.end(`<!doctype html><html lang="en"><title>${title}</title>
            <h1 tabindex="-1" autofocus>Order details</h1>
            ${field(before)}
            <iframe title="Delivery details" src="http://localhost:${port}/frame"></iframe>
            ${field(after)}
          </html>`);
          break;
        case '/frame':
          response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.end(`<!doctype html><html lang="en"><title>Delivery details</title>
            ${field(first)} ${field(second)}
          </html>`);
          break;
        default:
          response.writeHead(404).end();
      }
    });

    await once(server.listen(0, '127.0.0.1'), 'listening');
    const { port } = server.address() as AddressInfo;
    try {
      await use(`http://127.0.0.1:${port}/`);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    }
  },
});

test.use({ safariWindowTitle: title });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

// https://bugs.webkit.org/show_bug.cgi?id=326906
test('VoiceOver follows Tab into, through, and out of a cross-site iframe', async ({
  safariApp,
}, testInfo) => {
  test.setTimeout(180_000);
  const receiptsPath = testInfo.outputPath('focus-receipts.jsonl');
  const cursorsOn = (label: string) => ({
    keyboardCursor: expect.stringContaining(label),
    voiceOverCursor: expect.stringContaining(label),
  });

  await test.step(`Start on ${before}`, async () => {
    const receipt = await pressTab(safariApp, { target: before });
    await appendFile(receiptsPath, `${JSON.stringify({ start: before, receipt })}\n`);
  });

  const transitions = [
    ['forward', before, first],
    ['forward', first, second],
    ['forward', second, after],
    ['backward', after, second],
  ] as const;

  for (const [direction, from, to] of transitions) {
    const step = `${direction === 'forward' ? 'Tab' : 'Shift+Tab'} from ${from} to ${to}`;

    await test.step(step, async () => {
      const receipt = await pressTab(safariApp, { direction, target: to });

      await appendFile(receiptsPath, `${JSON.stringify({ direction, from, to, receipt })}\n`);
      expect(receipt).toMatchObject({ baseline: cursorsOn(from) });
    });
  }
});
