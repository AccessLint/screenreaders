import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkArchive, sha256 } from './packaging.ts';

await checkArchive('hosted', process.argv.slice(2), (archive) => {
  const temp = mkdtempSync(join(tmpdir(), 'Hosted test '));
  const home = join(temp, 'empty home');
  const root = join(temp, 'Screen Reader Lab');
  const launcher = join(root, 'scripts/screen-reader-lab');
  const targetId = 'accesslint-voiceover-hosted';
  const env = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };

  type ExpectedResult =
    | { type: 'sync'; state: string }
    | { type: 'permissionRequired'; permission: string }
    | { type: 'completed'; cursorVerified: true }
    | { type: 'failed'; code: string };

  function expectResult(expected: ExpectedResult, ...args: string[]) {
    const operationId = randomUUID();
    const reply = spawnSync(
      launcher,
      ['hosted', '--jsonl', '1', operationId, ...args, '--preview'],
      {
        env,
        cwd: home,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 15000,
      },
    );
    assert.ifError(reply.error);
    assert.equal(reply.status, expected.type === 'failed' ? 1 : 0);
    assert.equal(reply.stderr, '');
    assert.doesNotMatch(reply.stdout, /private guest data/);
    assert.ok(reply.stdout.endsWith('\n'));
    const events = reply.stdout
      .slice(0, -1)
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(events.pop(), { version: 1, operationId, targetId, ...expected });
    for (const event of events) {
      assert.equal(event.version, 1);
      assert.equal(event.operationId, operationId);
      assert.equal(event.targetId, targetId);
      assert.equal(event.type, 'progress');
      assert.ok(
        ['creating', 'starting', 'installing', 'checking', 'updating', 'connecting'].includes(
          event.step,
        ),
      );
    }
  }

  try {
    mkdirSync(home);
    execFileSync('/usr/bin/unzip', ['-q', archive, '-d', root]);
    const release = JSON.parse(readFileSync(join(root, 'release.json'), 'utf8'));
    assert.equal(release.interfaceVersion, 1);
    assert.equal(release.supportsPairing, true);
    assert.equal(release.supportsWorkerSync, true);
    assert.equal(release.supportsPairingRenewal, true);
    assert.ok(release.imageSize.compressedDiskBytes > 0);
    assert.ok(release.imageSize.downloadBytes >= release.imageSize.compressedDiskBytes);
    assert.ok(release.imageSize.uncompressedDiskBytes > 0);
    for (const [name, digest] of Object.entries(release.files)) {
      assert.equal(sha256(join(root, name)), digest, name);
    }
    const worker = join(root, 'guest/voiceover-worker');
    assert.equal(
      execFileSync(worker, ['version'], { cwd: home, env, encoding: 'utf8' }).trim(),
      release.worker,
    );
    const tart = join(root, 'runtime/tart.app/Contents/MacOS/tart');
    copyFileSync(new URL('../test/fake-tart.sh', import.meta.url), tart);
    chmodSync(tart, 0o700);

    const state = join(home, targetId, 'permission');
    expectResult({ type: 'sync', state: 'absent' }, 'sync', '6');
    expectResult({ type: 'permissionRequired', permission: 'automation' }, 'setup');
    expectResult({ type: 'sync', state: 'unpaired' }, 'sync', '6');
    for (const permission of [
      'automation',
      'accessibility',
      'voiceover-applescript',
      'screen-recording',
    ]) {
      writeFileSync(state, permission);
      const required: ExpectedResult = { type: 'permissionRequired', permission };
      expectResult(required, 'verify');
      expectResult(required, 'authorize', permission);
    }
    writeFileSync(state, 'verified');
    expectResult({ type: 'completed', cursorVerified: true }, 'verify');
    const calls = readFileSync(join(home, 'calls'), 'utf8');
    assert.doesNotMatch(calls, / permissions(?! --preview)/);
    assert.doesNotMatch(calls, /accesslint-voiceover-local|enroll|forward/);
    assert.equal(calls.match(/--request /g)?.length, 4);

    writeFileSync(state, 'verified\nprivate guest data');
    expectResult({ type: 'failed', code: 'permission_check_failed' }, 'verify');
    writeFileSync(join(home, targetId, 'service'), '/Users/admin/older-worker');
    expectResult({ type: 'sync', state: 'connected' }, 'sync', '6');
    expectResult({ type: 'sync', state: 'connected' }, 'sync', '6');
    assert.equal(readFileSync(join(home, 'calls'), 'utf8').match(/ sync --build 6/g)?.length, 1);
    writeFileSync(join(home, targetId, 'revoked'), '');
    expectResult({ type: 'failed', code: 'pairing_revoked' }, 'sync', '6');
    expectResult({ type: 'sync', state: 'unpaired' }, 'sync', '6', '--renew');
    expectResult({ type: 'sync', state: 'unpaired' }, 'sync', '6');
    console.log('Hosted archive passed JSONL setup with simulated Tart.');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
