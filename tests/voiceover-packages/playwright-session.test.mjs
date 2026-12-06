import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

// Load the real packed adapter under Playwright and stub the SDK only in its worker processes.
const spec = `
const { appendFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const sdkPath = require.resolve('@accesslint/voiceover');
const sdk = require(sdkPath);
const record = (event, url) => appendFileSync(process.env.VOICEOVER_FIXTURE_LOG, event + ' ' + url + '\\n');

require.cache[sdkPath].exports = {
  ...sdk,
  async withVoiceOver(target, use) {
    const url = target.href;
    const utterances = ['First heading', 'Second heading'];
    let position = 0;
    record('open Safari', url);
    try {
      await use({
        url,
        async currentSpeech() {
          return utterances[position] ?? null;
        },
        async move(direction) {
          if (direction === 'forward') position++;
          return utterances[position] ?? null;
        },
      });
    } finally {
      await delay(200);
      record('close Safari', url);
    }
  },
};

const { expect, test } = require('@accesslint/voiceover-playwright');
test.use({ baseURL: 'http://127.0.0.1:4173/' });

test('starts no session when the fixture is outside the test dependencies', () => {});

test('reuses one Safari session across speech assertions', async ({ voiceover }) => {
  expect(voiceover.url).toBe('http://127.0.0.1:4173/');
  expect(await voiceover.currentSpeech()).toBe('First heading');
  expect(await voiceover.move('forward')).toBe('Second heading');
  expect(await voiceover.currentSpeech()).toBe('Second heading');
});

test.describe('interrupted test', () => {
  test.use({ voiceoverURL: '/checkout' });

  test('waits for cleanup after timeout', async ({ voiceover }) => {
    test.setTimeout(100);
    expect(voiceover.url).toBe('http://127.0.0.1:4173/checkout');
    await new Promise(() => {});
  });
});

test.describe('failed assertion', () => {
  test.use({ voiceoverURL: 'https://example.com/order' });

  test('closes the Safari session after the assertion fails', async ({ voiceover }) => {
    expect(voiceover.url).toBe('https://example.com/order');
    expect(await voiceover.currentSpeech(), 'Speech assertion failed').toBe('Missing heading');
  });
});

test('rejects the Playwright page fixture', ({ page }) => {
  throw new Error('Unexpected Playwright page: ' + page.url());
});
`;

test('the packed Playwright fixture owns a lazy Safari session and tears down on test failures', t => {
  const directory = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), '.playwright-session-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = join(directory, 'voiceover.events');
  writeFileSync(join(directory, 'session.spec.cjs'), spec);

  const child = spawnSync(process.execPath, [
    require.resolve('@playwright/test/cli'), 'test', '--workers=1', '--reporter=json',
  ], {
    cwd: directory, env: { ...process.env, VOICEOVER_FIXTURE_LOG: log }, encoding: 'utf8', timeout: 20_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1, child.stderr || child.stdout);
  assert.match(child.stdout, /Test timeout of 100ms exceeded/);
  assert.match(child.stdout, /Speech assertion failed/);
  assert.match(child.stdout, /The Playwright browser, context, and page fixtures require a Playwright browser/);
  const report = JSON.parse(child.stdout);
  assert.equal(report.stats.expected, 2, child.stdout);
  assert.equal(report.stats.unexpected, 3, child.stdout);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
    'open Safari http://127.0.0.1:4173/',
    'close Safari http://127.0.0.1:4173/',
    'open Safari http://127.0.0.1:4173/checkout',
    'close Safari http://127.0.0.1:4173/checkout',
    'open Safari https://example.com/order',
    'close Safari https://example.com/order',
  ]);
});
