import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from '@playwright/test';

export type CheckboxPage = {
  url: string;
  reset(checked: boolean): Promise<void>;
};

export async function withCheckboxPage(markup: string, use: (page: CheckboxPage) => Promise<void>) {
  let current: { id: string; checked: boolean } | undefined;
  let readyId: string | undefined;
  const subscribers = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    const [pathname, search] = request.url?.split('?', 2) ?? [];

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
    } else if (pathname === '/') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(markup);
    } else {
      response.writeHead(404).end();
    }
  });

  await once(server.listen(0, '127.0.0.1'), 'listening');
  const { port } = server.address() as AddressInfo;

  try {
    await use({
      url: `http://127.0.0.1:${port}/`,
      async reset(checked) {
        const id = randomUUID();
        current = { id, checked };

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
