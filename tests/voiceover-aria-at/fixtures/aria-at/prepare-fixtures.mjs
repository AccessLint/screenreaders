import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const repository = 'https://github.com/w3c-cg/aria-at.git';
const cache = new URL('../../.cache/aria-at/', import.meta.url);
const plans = ['checkbox', 'checkbox-tri-state', 'switch', 'disclosure-faq'];

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });

  if (!response.ok) {
    throw new Error(`Could not download ${url} (HTTP ${response.status}).`);
  }

  return response.text();
}

const { stdout } = await run('git', ['ls-remote', repository, 'HEAD'], { timeout: 30_000 });
const [commit] = stdout.trim().split(/\s+/);

if (!/^[a-f0-9]{40}$/.test(commit)) {
  throw new Error('Could not resolve the latest ARIA-AT commit.');
}

await mkdir(cache, { recursive: true });
await Promise.all(plans.map(preparePlan));

async function preparePlan(name) {
  const plan = new URL(`https://raw.githubusercontent.com/w3c-cg/aria-at/${commit}/tests/apg/${name}/`);
  const references = await download(new URL('data/references.csv', plan));
  const reference = references.match(
    /^reference,metadata,"?(reference\/(?:[\w.-]+\/)*[\w.-]+\.html)"?(?=,|\r?$)/m,
  )?.[1];

  if (!reference || reference.split('/').includes('..')) {
    throw new Error(`Could not locate the reference HTML for the ARIA-AT ${name} plan at ${commit}.`);
  }

  const page = new URL(reference, plan);
  const html = await download(page);
  const assetPaths = new Set(
    Array.from(html.matchAll(/\b(?:href|src)="((?:css|js)\/[\w.-]+)"/g), ([, path]) => path),
  );
  const assets = await Promise.all(
    Array.from(assetPaths, async (path) => [`/${path}`, await download(new URL(path, page))]),
  );

  const destination = new URL(`${name}.json`, cache);
  const temporary = new URL(`${destination.href}.${randomUUID()}.tmp`);

  try {
    await writeFile(temporary, JSON.stringify({
      commit,
      reference,
      html,
      assets: Object.fromEntries(assets),
    }), { flag: 'wx' });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }

  console.log(`Prepared the ARIA-AT ${name} fixture from ${commit} (${reference}).`);
}
