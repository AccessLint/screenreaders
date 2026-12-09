import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from '@playwright/test';

export type CheckboxStart = 'before' | 'after' | 'lettuce';

export type CheckboxPage = {
  url: string;
  reset(checked: boolean, start: CheckboxStart): Promise<void>;
};

const snapshot = new URL('../../.cache/aria-at/checkbox.json', import.meta.url);

function readFixture(): { html: string; css: string; javascript: string } {
  try {
    return JSON.parse(readFileSync(snapshot, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('Run npm run fixtures:prepare in tests/voiceover-aria-at first.', {
        cause: error,
      });
    }

    throw error;
  }
}

export async function withCheckboxPage(
  fixtureMarkup: string | undefined,
  use: (page: CheckboxPage) => Promise<void>,
) {
  const fixture = readFixture();
  const markup =
    fixtureMarkup ??
    fixture.html
      .split(/\r?\n/)
      .filter(
        (line) =>
          !line.includes('="../../../shared/') &&
          !line.includes('="https://www.w3.org/StyleSheets/TR/2016/base.css"'),
      )
      .join('\n')
      .replace('  </head>', '    <script defer src="/checkbox-reset.js"></script>\n  </head>');
  const assets = new Map([
    ['/', { type: 'text/html', body: markup }],
    [
      '/css/checkbox.css',
      {
        type: 'text/css',
        body: fixture.css,
      },
    ],
    [
      '/js/checkbox.js',
      {
        type: 'text/javascript',
        body: fixture.javascript,
      },
    ],
    [
      '/checkbox-reset.js',
      {
        type: 'text/javascript',
        body: readFileSync(new URL('./checkbox-reset.js', import.meta.url)),
      },
    ],
  ]);
  let current: { id: string; checked: boolean; start: CheckboxStart } | undefined;
  let readyId: string | undefined;
  const subscribers = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    const [pathname = '', search] = request.url?.split('?', 2) ?? [];
    const asset = assets.get(pathname);

    if (pathname === '/updates') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      response.flushHeaders();
      subscribers.add(response);
      response.once('close', () => subscribers.delete(response));

      if (current) {
        response.write(`data: ${JSON.stringify(current)}\n\n`);
      }
    } else if (pathname === '/ready') {
      const id = new URLSearchParams(search).get('id');
      if (id === current?.id) {
        readyId = id;
      }
      response.writeHead(204).end();
    } else if (asset) {
      response.writeHead(200, { 'Content-Type': `${asset.type}; charset=utf-8` }).end(asset.body);
    } else {
      response.writeHead(404).end();
    }
  });

  await once(server.listen(0, '127.0.0.1'), 'listening');
  const { port } = server.address() as AddressInfo;

  try {
    await use({
      url: `http://127.0.0.1:${port}/`,
      async reset(checked, start) {
        const id = randomUUID();
        current = { id, checked, start };

        for (const response of subscribers) {
          response.write(`data: ${JSON.stringify(current)}\n\n`);
        }

        await expect
          .poll(() => readyId, { message: 'Wait for the checkbox fixture to reset' })
          .toBe(id);
      },
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
}
