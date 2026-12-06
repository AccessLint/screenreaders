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
  async withWebKitVoiceOver(page, use) {
    const url = page.url();
    let position = 0;
    record('attach', url);
    try {
      await use({
        url,
        async run({ command }) {
          if (command.kind === 'move') position++;
          return position;
        },
      });
    } finally {
      await delay(200);
      if (page.isClosed()) throw new Error('Playwright closed the page before VoiceOver restored.');
      record('release', url);
    }
  },
};

const { expect, test: voiceoverTest } = require('@accesslint/voiceover-playwright');
const test = voiceoverTest.extend({
  page: async ({}, use) => {
    let currentURL = '';
    let closed = false;
    try {
      await use({
        async goto(url) { currentURL = url; record('navigate', url); },
        url: () => currentURL,
        isClosed: () => closed,
      });
    } finally {
      closed = true;
      record('close page', currentURL);
    }
  },
});
test.use({ baseURL: 'http://127.0.0.1:4173/', browserName: 'webkit', headless: false });

test('starts no session when the fixture is outside the test dependencies', () => {});

test('reuses one lease on the test page', async ({ page, voiceover }) => {
  expect(voiceover.url).toBe('http://127.0.0.1:4173/');
  expect(voiceover.url).toBe(page.url());
  expect(await voiceover.run({ id: 'first', command: { kind: 'read' } })).toBe(0);
  expect(await voiceover.run({ id: 'next', command: { kind: 'move', direction: 'forward' } })).toBe(1);
});

test.describe('interrupted test', () => {
  test.use({ voiceoverURL: '/checkout' });

  test('waits for cleanup after timeout', async ({ voiceover }) => {
    test.setTimeout(100);
    expect(voiceover.url).toBe('http://127.0.0.1:4173/checkout');
    await new Promise(() => {});
  });
});
`;

test('the packed Playwright session is lazy and releases VoiceOver before closing the page', t => {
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
  const report = JSON.parse(child.stdout);
  assert.equal(report.stats.expected, 2, child.stdout);
  assert.equal(report.stats.unexpected, 1, child.stdout);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
    'navigate http://127.0.0.1:4173/',
    'attach http://127.0.0.1:4173/',
    'release http://127.0.0.1:4173/',
    'close page http://127.0.0.1:4173/',
    'navigate http://127.0.0.1:4173/checkout',
    'attach http://127.0.0.1:4173/checkout',
    'release http://127.0.0.1:4173/checkout',
    'close page http://127.0.0.1:4173/checkout',
  ]);
});
