import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const headings = ['Project overview', 'Project details'] as const;
export const headingMarkup = `<!doctype html>
  <html lang="en">
    <title>Safari VoiceOver fixture</title>
    <main><h1>${headings[0]}</h1><h2>${headings[1]}</h2></main>
  </html>`;

export async function withSafariFixture<T>(
  use: (url: string) => Promise<T>,
  markup = headingMarkup,
): Promise<T> {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(markup);
  });

  await once(server.listen(0, '127.0.0.1'), 'listening');

  try {
    return await use('http://127.0.0.1:' + (server.address() as AddressInfo).port);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
