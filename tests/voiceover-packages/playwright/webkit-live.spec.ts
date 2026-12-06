import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { attachVoiceOverToWebKit, type VoiceOverSession } from '@accesslint/voiceover';
import { expect, test as base } from '@accesslint/voiceover-playwright';

const headings = ['Cobalt Meridian', 'Amber Switchback'];
const title = 'Playwright WebKit VoiceOver fixture';

const test = base.extend({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern for fixture dependencies.
  baseURL: async ({}, use) => {
    const server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(`
        <!doctype html>
        <html lang="en">
          <title>${title}</title>
          <main><h1>${headings[0]}</h1><h2>${headings[1]}</h2></main>
        </html>
      `);
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    try {
      await use('http://127.0.0.1:' + (server.address() as AddressInfo).port);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
});

test.use({ browserName: 'webkit', headless: false });
test.skip(process.env.ACCESSLINT_WEBKIT_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('matches a headed WebKit page, reads both headings, and releases VoiceOver', async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000);

  if (!baseURL) throw new Error('The WebKit smoke server did not provide a URL.');

  await page.goto(baseURL);
  await expect(page.getByRole('heading')).toHaveText(headings);

  const voiceover = await attachVoiceOverToWebKit(page);
  try {
    await hearHeadings(voiceover);
  } finally {
    const cleanup = await voiceover.close();

    await testInfo.attach('VoiceOver cleanup', {
      body: JSON.stringify(cleanup, null, 2),
      contentType: 'application/json',
    });

    expect(cleanup).toMatchObject({
      status: 'verified',
      voiceover: 'restored',
      browser: 'playwright-owned',
    });
    await expect(page).toHaveTitle(title);
    await expect(page.getByRole('heading')).toHaveText(headings);
  }
});

async function hearHeadings(voiceover: VoiceOverSession) {
  const initial = await voiceover.run({ id: 'initial', command: { kind: 'read' } });
  expect(initial).toMatchObject({ outcome: 'completed', source: 'current-speech' });

  let utterance = initial.outcome === 'completed' ? initial.speech : null;
  const heard = new Set(headings.filter((heading) => utterance?.includes(heading)));
  let enteredWindow = false;
  let enteredWeb = false;

  for (let move = 0; move < 16 && (move === 0 || heard.size < headings.length); move++) {
    const context = utterance?.toLowerCase() ?? '';
    let direction: 'in' | 'forward' = 'forward';

    if (!enteredWindow && context.includes('window')) {
      enteredWindow = true;
      direction = 'in';
    } else if (!enteredWeb && (context.includes('web area') || context.includes('web content'))) {
      enteredWeb = true;
      direction = 'in';
    }

    const receipt = await voiceover.run({
      id: 'move-' + move,
      command: { kind: 'move', direction },
    });
    expect(receipt).toMatchObject({ outcome: 'completed', source: 'move-response' });

    utterance = receipt.outcome === 'completed' ? receipt.speech : null;
    const heading = headings.find((text) => utterance?.includes(text));

    if (heading && !heard.has(heading)) {
      const current = await voiceover.run({ id: 'heading-' + move, command: { kind: 'read' } });
      expect(current).toMatchObject({
        outcome: 'completed',
        speech: expect.stringContaining(heading),
      });
      heard.add(heading);
    }
  }

  expect(heard).toEqual(new Set(headings));
}
