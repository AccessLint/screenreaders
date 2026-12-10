import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const beforeLink = 'Navigate forwards from here';
export const afterLink = 'Navigate backwards from here';

type Snapshot = {
  html: string;
  assets: Record<string, string>;
};

async function readFixture(plan: string): Promise<Snapshot> {
  const snapshot = new URL(`../../.cache/aria-at/${plan}.json`, import.meta.url);

  try {
    const fixture = JSON.parse(await readFile(snapshot, 'utf8')) as Snapshot;

    if (!fixture.assets) {
      throw new Error(`Refresh the ${plan} snapshot with npm run fixtures:prepare.`);
    }

    return fixture;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('Run npm run fixtures:prepare in tests/voiceover-aria-at first.', {
        cause: error,
      });
    }

    throw error;
  }
}

export async function withAriaAtPage(plan: string, use: (url: string) => Promise<void>) {
  const fixture = await readFixture(plan);
  const html = fixture.html
    .split(/\r?\n/)
    .filter(
      (line) =>
        !line.includes('="../../../shared/') &&
        !line.includes('="https://www.w3.org/StyleSheets/TR/2016/base.css"'),
    )
    .join('\n');
  const assets = new Map(
    Object.entries(fixture.assets).map(([path, body]) => [
      path,
      { type: path.endsWith('.css') ? 'text/css' : 'text/javascript', body },
    ]),
  );

  assets.set('/', { type: 'text/html', body: html });

  const server = createServer((request, response) => {
    const [pathname = ''] = request.url?.split('?', 1) ?? [];
    const asset = assets.get(pathname);

    if (asset) {
      response.writeHead(200, { 'Content-Type': `${asset.type}; charset=utf-8` }).end(asset.body);
    } else {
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
}
