import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const repository = 'https://github.com/w3c-cg/aria-at.git';
const destination = new URL('../../.cache/aria-at/checkbox.json', import.meta.url);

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

const plan = new URL(`https://raw.githubusercontent.com/w3c-cg/aria-at/${commit}/tests/apg/checkbox/`);
const references = await download(new URL('data/references.csv', plan));
const reference = references.match(
  /^reference,metadata,"?(reference\/(?:[\w.-]+\/)*[\w.-]+\.html)"?(?=,|\r?$)/m,
)?.[1];

if (!reference || reference.split('/').includes('..')) {
  throw new Error(`Could not locate the reference HTML for the ARIA-AT checkbox plan at ${commit}.`);
}

const page = new URL(reference, plan);
const [html, css, javascript] = await Promise.all([
  download(page),
  download(new URL('css/checkbox.css', page)),
  download(new URL('js/checkbox.js', page)),
]);
await mkdir(new URL('.', destination), { recursive: true });
const temporary = new URL(`${destination.href}.${randomUUID()}.tmp`);

try {
  await writeFile(temporary, JSON.stringify({ commit, reference, html, css, javascript }), {
    flag: 'wx',
  });
  await rename(temporary, destination);
} finally {
  await rm(temporary, { force: true });
}

console.log(`Prepared the ARIA-AT checkbox fixture from ${commit} (${reference}).`);
