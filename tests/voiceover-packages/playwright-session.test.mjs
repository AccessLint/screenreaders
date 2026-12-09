import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

// Run the packed adapter under Playwright with the SDK session stubbed.
const spec = `
const { appendFileSync } = require('node:fs');
const sdkPath = require.resolve('@accesslint/voiceover');
const sdk = require(sdkPath);

require.cache[sdkPath].exports = {
  ...sdk,
  async withVoiceOver(target, use) {
    const log = process.env.VOICEOVER_FIXTURE_LOG;
    const headings = ['First heading', 'Second heading'];
    let position = 0;
    appendFileSync(log, 'open\\n');
    try {
      await use({
        url: target.href,
        async currentSpeech() {
          return headings[position];
        },
        async move() {
          return headings[++position];
        },
      });
    } finally {
      appendFileSync(log, 'close\\n');
    }
  },
};

const { expect, test } = require('@accesslint/voiceover-playwright');
const html = '<h1>First heading</h1><h2>Second heading</h2>';
test.use({ fixtureMarkup: html });

test('serves a fixture and reads headings through one Safari session', async ({ voiceover, fixtureURL }) => {
  expect(voiceover.url).toBe(new URL(fixtureURL).href);
  const response = await fetch(voiceover.url);
  expect(await response.text()).toBe(html);
  expect(await voiceover.currentSpeech()).toBe('First heading');
  expect(await voiceover.move('forward')).toBe('Second heading');
});
`;

test('the packed Playwright fixture opens and closes one Safari session', (t) => {
  const directory = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), '.playwright-session-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = join(directory, 'voiceover.events');
  writeFileSync(join(directory, 'session.spec.cjs'), spec);

  const child = spawnSync(
    process.execPath,
    [
      require.resolve('@playwright/test/cli'),
      'test',
      '--workers=1',
      '--reporter=list',
      '--output',
      join(directory, 'test-results'),
    ],
    {
      cwd: directory,
      env: { ...process.env, VOICEOVER_FIXTURE_LOG: log },
      encoding: 'utf8',
      timeout: 20_000,
    },
  );

  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.equal(readFileSync(log, 'utf8'), 'open\nclose\n');
});
