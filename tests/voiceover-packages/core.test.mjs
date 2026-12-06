import {
  attachVoiceOverToWebKit, captureVoiceOver, openVoiceOver, withWebKitVoiceOver, withVoiceOver,
} from '@accesslint/voiceover';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('the packed library supports both Node module loaders and includes its XCTest project', async () => {
  assert.equal(require('@accesslint/voiceover').captureVoiceOver, captureVoiceOver);
  assert.equal(require('@accesslint/voiceover').openVoiceOver, openVoiceOver);
  assert.equal(require('@accesslint/voiceover').attachVoiceOverToWebKit, attachVoiceOverToWebKit);
  assert.equal(require('@accesslint/voiceover').withWebKitVoiceOver, withWebKitVoiceOver);
  assert.equal(require('@accesslint/voiceover').withVoiceOver, withVoiceOver);
  const entry = import.meta.resolve('@accesslint/voiceover');
  const files = await readdir(new URL('.', entry));
  assert.ok(files.includes('voiceover.js'));
  assert.ok(!files.includes('VoiceOver.js'));
  assert.ok(!files.includes('Commands.js'));
  const project = new URL('../native/VoiceOverRunner.xcodeproj/', entry);
  await access(new URL('project.pbxproj', project));
  await access(new URL('xcshareddata/xcschemes/VoiceOverRunner.xcscheme', project));
  await access(new URL('../RunnerProtocol.swift', project));
  await access(new URL('../RunnerSocket.swift', project));
  await access(new URL('../VoiceOverUITests.swift', project));
});

for (const [signal, expectedExit] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`the packed CLI waits for cooperative teardown on ${signal}`, { timeout: 5_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'voiceover-cli-signals-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const preload = join(directory, 'capture.cjs');
    const entry = JSON.stringify(require.resolve('@accesslint/voiceover'));
    await writeFile(preload, `
      const sdk = require(${entry});
      require.cache[${entry}].exports = {
        ...sdk,
        captureVoiceOver(_url, { signal, handleProcessSignals }) {
          if (handleProcessSignals !== false) throw new Error('Playwright still owns process signals.');
          return new Promise((_resolve, reject) => {
            const keepAlive = setInterval(() => {}, 1_000);
            signal.addEventListener('abort', () => {
              clearInterval(keepAlive);
              setTimeout(() => {
                process.send('restored');
                reject(signal.reason);
              }, 50);
            }, { once: true });
            process.send('ready');
          });
        },
      };
    `);

    const executable = require.resolve('@accesslint/voiceover-cli/lib/voiceover.js');
    const child = fork(executable, ['open', 'https://example.com/'], {
      execArgv: ['--require', preload],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    const messages = [];
    child.on('message', (message) => messages.push(message));
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', (error) => { errors += error; });
    const exited = once(child, 'close');

    const [first] = await Promise.race([once(child, 'message'), exited]);
    assert.equal(first, 'ready', errors);
    assert.ok(child.kill(signal));
    assert.deepEqual(await exited, [expectedExit, null], errors);
    assert.deepEqual(messages, ['ready', 'restored']);
  });
}
