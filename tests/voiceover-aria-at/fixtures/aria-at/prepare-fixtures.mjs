import { hash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import fixture from './upstream-fixtures.json' with { type: 'json' };

const source = new URL(
  `https://raw.githubusercontent.com/w3c-cg/aria-at/${fixture.commit}/${fixture.reference}/`,
);
const cache = new URL(`../../.cache/aria-at/${fixture.commit}/`, import.meta.url);

async function prepareFile(path, expectedChecksum) {
  const destination = new URL(path, cache);
  const cached = await readFile(destination).catch((error) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  });

  if (cached && hash('sha256', cached) === expectedChecksum) {
    return;
  }

  const url = new URL(path, source);
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });

  if (!response.ok) {
    throw new Error(`Could not download ${url} (HTTP ${response.status}).`);
  }

  const contents = Buffer.from(await response.arrayBuffer());

  if (hash('sha256', contents) !== expectedChecksum) {
    throw new Error(`ARIA-AT fixture checksum mismatch for ${url}.`);
  }

  await mkdir(new URL('.', destination), { recursive: true });
  const temporary = new URL(`${destination.href}.${randomUUID()}.tmp`);

  try {
    await writeFile(temporary, contents, { flag: 'wx' });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

await Promise.all(
  Object.entries(fixture.sha256).map(([path, checksum]) => prepareFile(path, checksum)),
);
