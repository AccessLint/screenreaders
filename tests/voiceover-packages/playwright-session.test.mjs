import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

test('the packed collector preserves cursor text and fresh move announcements', async () => {
  const { collectAnnouncements } = require('@accesslint/voiceover-playwright');
  const commands = [];
  const session = {
    async run({ command }) {
      commands.push(command);
      const read = command.kind === 'read';
      return {
        outcome: 'completed',
        dispatch: 'sent',
        source: read ? 'cursor-text' : 'move-announcement',
        speech: read ? 'Start heading level 1' : commands.length === 2 ? 'link Reviews' : null,
        cursorText: read ? 'Start heading level 1' : 'Reviews link',
      };
    },
  };
  assert.deepEqual(await collectAnnouncements(session, { maxMoves: 2 }), [
    'Start heading level 1', 'link Reviews',
  ]);
  assert.equal(commands.length, 3);
});

// Run the packed adapter under Playwright with the SDK session stubbed.
const spec = `
const { appendFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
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
        async run({ command }, { signal } = {}) {
          if (signal?.aborted) {
            return { outcome: 'interrupted', dispatch: 'not-sent', reason: signal.reason };
          }
          if (command.kind === 'observe') {
            return { outcome: 'pending', dispatch: 'unknown' };
          }
          return {
            outcome: 'completed',
            dispatch: 'sent',
            source: 'cursor-text',
            speech: headings[position],
          };
        },
      });
    } finally {
      appendFileSync(log, 'close\\n');
    }
  },
};

const safariPath = join(dirname(require.resolve('@accesslint/voiceover-playwright')), 'safari.js');
require(safariPath).withSafariApp = async (target, windowTitle, use) => {
  const log = process.env.VOICEOVER_FIXTURE_LOG;
  appendFileSync(log, 'app open\\n');
  try {
    await use({
      applicationId: 'com.apple.Safari',
      async run() {
        return { outcome: 'blocked', dispatch: 'not-sent', reason: 'Input unavailable' };
      },
    });
  } finally {
    appendFileSync(log, 'app close\\n');
  }
};

const { expect, test } = require('@accesslint/voiceover-playwright');
const html = '<h1>First heading</h1><h2>Second heading</h2>';
test.use({ fixtureMarkup: html });

function attachments(testInfo) {
  return testInfo.attachments.map(({ name, body, contentType }) => ({
    name,
    receipt: JSON.parse(body.toString()),
    contentType,
  }));
}

test('serves a fixture and reads headings through one Safari session', async ({ voiceover, fixtureURL }, testInfo) => {
  expect(voiceover.url).toBe(new URL(fixtureURL).href);
  const response = await fetch(voiceover.url);
  expect(await response.text()).toBe(html);
  expect(await voiceover.currentSpeech()).toBe('First heading');
  expect(await voiceover.move('forward')).toBe('Second heading');

  const read = await voiceover.run({ id: 'heading', command: { kind: 'read' } });
  const pending = await voiceover.run({ id: 'observation', command: { kind: 'observe' } });
  const interrupted = await voiceover.run(
    { id: 'cancelled', command: { kind: 'read' } },
    { signal: AbortSignal.abort('Cancelled by the test') },
  );

  expect(read).toMatchObject({ outcome: 'completed', speech: 'Second heading' });
  expect(pending).toMatchObject({ outcome: 'pending' });
  expect(interrupted).toMatchObject({ outcome: 'interrupted', reason: 'Cancelled by the test' });
  expect(attachments(testInfo)).toEqual([
    { name: 'VoiceOver read (heading)', receipt: read, contentType: 'application/json' },
    { name: 'VoiceOver observe (observation)', receipt: pending, contentType: 'application/json' },
    { name: 'VoiceOver read (cancelled)', receipt: interrupted, contentType: 'application/json' },
  ]);
});

test('attaches a receipt for a blocked Safari app command', async ({ safariApp }, testInfo) => {
  expect(safariApp.applicationId).toBe('com.apple.Safari');
  const blocked = await safariApp.run({ id: 'activation', command: { kind: 'act', action: 'vo-activate' } });

  expect(blocked).toMatchObject({ outcome: 'blocked' });
  expect(attachments(testInfo)).toEqual([
    { name: 'VoiceOver vo-activate (activation)', receipt: blocked, contentType: 'application/json' },
  ]);
});

test('opens a fresh Safari app session after a context throws', async ({ safariAppContext }) => {
  const firstAttempt = new Error('Interrupted');

  await expect(safariAppContext(async () => { throw firstAttempt; })).rejects.toBe(firstAttempt);
  await safariAppContext(async (session) => {
    expect(session.applicationId).toBe('com.apple.Safari');
  });
});
`;

test('the packed Playwright fixtures close each Safari session', (t) => {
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
  assert.equal(readFileSync(log, 'utf8'), 'open\nclose\n' + 'app open\napp close\n'.repeat(3));
});
