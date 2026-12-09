import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

test('pressTab sends one key in each direction and checks where both cursors land', async () => {
  const { pressTab } = require('@accesslint/voiceover-playwright');
  const start = { keyboardCursor: 'Order summary', voiceOverCursor: 'Order summary, group', phrase: '' };
  const next = { keyboardCursor: 'Shipping address', voiceOverCursor: ' Shipping\naddress ', phrase: '' };
  const commands = [];
  let current = start;
  const safari = {
    async run(request) {
      commands.push(request);
      const baseline = current;
      current = request.command.action === 'tab' ? next : start;
      return { outcome: 'observed', actionStatus: 'sent', baseline, after: current };
    },
  };

  assert.deepEqual((await pressTab(safari)).after, next);
  assert.deepEqual(
    (await pressTab(safari, { direction: 'backward', target: 'Order summary' })).after,
    start,
  );
  assert.deepEqual(commands.map(({ command }) => command), [
    { kind: 'act', action: 'tab', observationMs: 5000 },
    { kind: 'act', action: 'shift-tab', observationMs: 5000 },
  ]);
  assert.notEqual(commands[0].id, commands[1].id);
});

test('pressTab rejects a stuck VoiceOver cursor even when it speaks the destination', async () => {
  const { pressTab } = require('@accesslint/voiceover-playwright');
  const stuck = { keyboardCursor: 'Shipping address', voiceOverCursor: 'Order summary', phrase: 'Shipping address' };
  const safari = {
    async run() {
      return {
        outcome: 'observed',
        actionStatus: 'sent',
        baseline: { keyboardCursor: 'Order summary', voiceOverCursor: 'Order summary', phrase: '' },
        samples: [stuck],
        after: stuck,
      };
    },
  };

  await assert.rejects(pressTab(safari, { target: 'Shipping address' }), /VoiceOver cursor did not follow/);
});

// Run the packed adapter under Playwright with stubbed desktop operations.
const spec = `
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { appendFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const sdkPath = require.resolve('@accesslint/voiceover');
const sdk = require(sdkPath);
const record = (event, url) => appendFileSync(process.env.VOICEOVER_FIXTURE_LOG, event + ' ' + url + '\\n');
const safariPid = 2147483647;
let launchedURL;

const execFile = childProcess.execFile;
const realExec = promisify(execFile);
childProcess.execFile = (...args) => execFile(...args);
childProcess.execFile[promisify.custom] = async (command, args) => {
  if (command === '/usr/bin/pgrep' && args.join(' ') === '-x Safari') {
    if (!launchedURL) throw Object.assign(new Error('Safari is closed'), { code: 1 });
    return { stdout: String(safariPid), stderr: '' };
  }
  if (command === '/usr/bin/open') {
    assert.deepEqual(args.slice(0, -1), ['-F', '-b', 'com.apple.Safari']);
    launchedURL = args.at(-1);
    record('launch app', launchedURL);
    return { stdout: '', stderr: '' };
  }
  return realExec(command, args);
};

const kill = process.kill;
process.kill = (pid, signal) => {
  if (pid !== safariPid) return kill(pid, signal);
  assert.equal(signal, 'SIGTERM');
  assert.ok(launchedURL);
  record('terminate app', launchedURL);
  launchedURL = undefined;
  return true;
};

require.cache[sdkPath].exports = {
  ...sdk,
  async withVoiceOver(target, use) {
    const attach = target.applicationId === 'com.apple.Safari';
    const url = attach ? launchedURL : target.href;
    assert.ok(url);
    const utterances = ['First heading', 'Second heading'];
    let position = 0;
    record(attach ? 'attach app' : 'open Safari', url);
    try {
      await use({
        url,
        async window() {
          return { bundleId: 'com.apple.Safari', processId: safariPid, windowTitle: 'Nested content' };
        },
        async currentSpeech() {
          return utterances[position] ?? null;
        },
        async move(direction) {
          if (direction === 'forward') position++;
          return utterances[position] ?? null;
        },
        async run({ command }) {
          return {
            outcome: 'completed',
            source: command.kind === 'read' ? 'current-speech' : 'move-response',
            speech: command.kind === 'read' ? await this.currentSpeech() : await this.move(command.direction),
          };
        },
      });
    } finally {
      await delay(200);
      record(attach ? 'detach app' : 'close Safari', url);
    }
  },
};

const { collectAnnouncements, expect, test } = require('@accesslint/voiceover-playwright');
test.use({ baseURL: 'http://127.0.0.1:4173/' });

test('starts no session when the fixture is outside the test dependencies', () => {});

test('reuses one Safari session across speech assertions', async ({ voiceover }) => {
  expect(voiceover.url).toBe('http://127.0.0.1:4173/');
  expect(await voiceover.currentSpeech()).toBe('First heading');
  expect(await voiceover.move('forward')).toBe('Second heading');
  expect(await voiceover.currentSpeech()).toBe('Second heading');
});

test.describe('inline HTML', () => {
  const html = '<title>Local fixture</title><h1>First heading</h1>';
  let servedURL;
  test.use({ fixtureMarkup: html, voiceoverURL: '/inline' });

  test('serves markup locally and collects the bounded transcript', async ({ voiceover, fixtureURL }) => {
    servedURL = fixtureURL;
    expect(voiceover.url).toBe(new URL('/inline', fixtureURL).href);
    const response = await fetch(voiceover.url);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await response.text()).toBe(html);

    expect(await collectAnnouncements(voiceover, { maxMoves: 2, next: () => undefined })).toEqual(['First heading']);
    expect(await collectAnnouncements(voiceover, { maxMoves: 1 })).toEqual(['First heading', 'Second heading']);
  });

  test.afterAll(async () => {
    await expect(fetch(servedURL, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
  });
});

test.describe('app attachment', () => {
  test.use({ voiceoverURL: 'https://example.com/nested', safariWindowTitle: 'Nested' });

  test('detaches and terminates the app after a timeout', async ({ safariApp }) => {
    test.setTimeout(100);
    expect((await safariApp.window()).windowTitle).toBe('Nested content');
    await new Promise(() => {});
  });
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
  assert.equal(report.stats.expected, 3, child.stdout);
  assert.equal(report.stats.unexpected, 4, child.stdout);
  const events = readFileSync(log, 'utf8').trim().replaceAll(/127\.0\.0\.1:\d+\/inline/g, '127.0.0.1:<port>/inline');
  assert.deepEqual(events.split('\n'), [
    'open Safari http://127.0.0.1:4173/',
    'close Safari http://127.0.0.1:4173/',
    'open Safari http://127.0.0.1:<port>/inline',
    'close Safari http://127.0.0.1:<port>/inline',
    'launch app https://example.com/nested',
    'attach app https://example.com/nested',
    'detach app https://example.com/nested',
    'terminate app https://example.com/nested',
    'open Safari http://127.0.0.1:4173/checkout',
    'close Safari http://127.0.0.1:4173/checkout',
    'open Safari https://example.com/order',
    'close Safari https://example.com/order',
  ]);
});
