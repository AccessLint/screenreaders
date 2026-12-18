import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createVoiceOverReservation } from '@accesslint/voiceover';
import { checkRegistration, readEnrollment } from '../src/enrollment.ts';
import { renewWorker, syncWorker } from '../src/worker-sync.ts';

const digest = 'a'.repeat(64);

function fixture(t: TestContext, operation: 'sync' | 'renew' = 'sync') {
  const home = mkdtempSync(join(tmpdir(), 'worker sync '));
  const directory = join(home, 'Library/Application Support/AccessLint/ScreenReaderLab');
  const file = join(directory, 'enrollment.json');
  const root = join(directory, 'workers', digest);
  const reservation = join(directory, 'desktop/desktop.lease');
  const saved = JSON.stringify({
    railsUrl: 'https://app.accesslint.com',
    secret: 'x'.repeat(43),
    registered: true,
  });
  mkdirSync(root, { recursive: true });
  writeFileSync(file, saved, { mode: 0o600 });
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    rmSync(home, { recursive: true, force: true });
  });

  const calls: string[] = [];
  const response = { status: 200, reservation: null as string | null, expired: false };
  globalThis.fetch = async (url, options) => {
    calls.push('assignment');
    assert.equal(existsSync(reservation), operation === 'sync');
    assert.equal(String(url), 'https://app.accesslint.com/api/v1/voiceover_worker/tunnel');
    if (response.expired && calls.length === 2) {
      assert.deepEqual(JSON.parse(String(options?.body)), {
        reservation: response.reservation,
        idle: true,
      });
      response.reservation = null;
    } else {
      assert.equal(options?.body, '{}');
    }

    return Response.json(
      {
        worker_id: '1',
        user_id: '2',
        account_id: '3',
        resource: 'https://vm.test/mcp',
        connector_url: 'https://connector.test',
        reservation: response.reservation,
        can_release_idle: response.expired,
      },
      { status: response.status },
    );
  };
  const operations: NonNullable<Parameters<typeof syncWorker>[3]> = {
    reserve: createVoiceOverReservation,
    async permissions({ preview, request } = {}) {
      calls.push('permissions');
      assert.ok(existsSync(reservation));
      assert.equal(preview, true);

      return request ? 'verified' : 'accessibility';
    },
    async activate(input) {
      calls.push('switch');
      assert.deepEqual(input, { directory, digest, build: 6, resume: true });
      assert.ok(existsSync(reservation));

      return 'ready';
    },
  };
  async function sync(approve = false) {
    const result = await syncWorker(
      file,
      root,
      {
        build: 6,
        resume: true,
        request: approve ? 'accessibility' : undefined,
      },
      operations,
    );
    assert.equal(readFileSync(file, 'utf8'), saved);
    assert.equal(existsSync(reservation), false);

    return result;
  }

  return { calls, sync, response, directory, operations, reservation, file, root, saved };
}

test('a pending server reservation or uncertain assignment leaves the worker running', async (t) => {
  const { sync, calls, response } = fixture(t);
  response.reservation = randomUUID();
  assert.equal(await sync(), 'busy');
  response.status = 401;
  assert.equal(await sync(), 'pairing_revoked');
  response.status = 503;
  assert.equal(await sync(), 'connection_unconfirmed');
  assert.deepEqual(calls, ['assignment', 'assignment', 'assignment']);
});

test('a paused service can clear an expired reservation under the guest lock', async (t) => {
  const { sync, calls, response } = fixture(t);
  response.reservation = randomUUID();
  response.expired = true;
  assert.equal(await sync(true), 'ready');
  assert.deepEqual(calls, ['assignment', 'assignment', 'permissions', 'switch']);
});

test('only an abandoned update can be recovered by another update', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const { sync, reservation, directory } = fixture(t);
  const lock = createVoiceOverReservation(join(directory, 'desktop'));
  for (const id of [randomUUID(), 'worker-update']) {
    writeFileSync(
      reservation,
      JSON.stringify({ id, ownerPid: id === 'worker-update' ? process.pid : 2_000_000_000 }),
    );
    assert.throws(() => lock.acquire('worker-update'), { code: 'VOICEOVER_DESKTOP_BUSY' });
    assert.ok(existsSync(reservation));
  }
  writeFileSync(reservation, JSON.stringify({ id: 'worker-update', ownerPid: 2_000_000_000 }));
  assert.equal(await sync(true), 'ready');
});

test('a session winning the race for the desktop prevents the update', async (t) => {
  const { sync, calls, operations } = fixture(t);
  operations.reserve = () => ({
    acquire() {
      throw Object.assign(new Error('In use'), { code: 'VOICEOVER_DESKTOP_BUSY' });
    },
    recoverAfterReboot: () => 'busy',
    idle: () => false,
    release: () => assert.fail('An unowned reservation cannot be released'),
  });
  assert.equal(await sync(), 'busy');
  assert.deepEqual(calls, []);
});

test('permission approval repeats safety checks, holds the lease through activation and keeps the pairing', async (t) => {
  const { sync, calls } = fixture(t);
  assert.equal(await sync(), 'accessibility');
  assert.equal(await sync(true), 'ready');
  assert.deepEqual(calls, ['assignment', 'permissions', 'assignment', 'permissions', 'switch']);
});

test('a failed switch releases the upgrade reservation', async (t) => {
  const { sync, reservation, operations } = fixture(t);
  operations.activate = async () => {
    throw new Error('launcher failed');
  };
  await assert.rejects(sync(true), /launcher failed/);
  assert.ok(!existsSync(reservation));
});

function renewal(t: TestContext) {
  const context = fixture(t, 'renew');
  const { file, root, calls, response, reservation, directory } = context;
  response.status = 401;
  const operations: NonNullable<Parameters<typeof renewWorker>[3]> = {
    reserve(path) {
      return {
        ...createVoiceOverReservation(path),
        idle() {
          calls.push('idle');

          return true;
        },
      };
    },
    async pause(input) {
      calls.push('pause');
      assert.ok(existsSync(reservation));
      assert.deepEqual(input, { directory, digest, build: 7 });

      return 'paused';
    },
  };
  const renew = () => renewWorker(file, root, 7, operations);

  return { ...context, operations, renew };
}

test('registration only reports a revoked production pairing on a confirmed 401', async (t) => {
  const { file, calls, saved, response } = renewal(t);
  for (const [status, state] of [
    [401, 'pairing_revoked'],
    [503, 'connection_unconfirmed'],
    [202, 'connection_unconfirmed'],
    [200, 'paired'],
  ] as const) {
    response.status = status;
    response.reservation = randomUUID();
    response.expired = status === 200;
    assert.equal((await checkRegistration(file)).state, state);
    assert.equal(readFileSync(file, 'utf8'), saved);
  }
  for (const change of [{ registered: false }, { railsUrl: 'https://other.test' }]) {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), ...change }));
    assert.equal((await checkRegistration(file)).state, 'worker_unknown');
  }
  rmSync(file);
  assert.equal((await checkRegistration(file)).state, 'worker_unknown');
  assert.equal(calls.length, 4);
});

test('renewal checks again before rotating a revoked pairing under the desktop lease', async (t) => {
  const { file, calls, response, renew, saved, reservation } = renewal(t);
  assert.equal((await checkRegistration(file)).state, 'pairing_revoked');
  for (const status of [200, 202, 503]) {
    response.status = status;
    assert.equal(await renew(), 'connection_unconfirmed');
    assert.equal(readFileSync(file, 'utf8'), saved);
  }
  assert.deepEqual(calls, Array(4).fill('assignment'));
  response.status = 401;
  assert.equal(await renew(), 'unpaired');
  assert.deepEqual(calls.slice(4), ['assignment', 'idle', 'pause']);
  assert.ok(!existsSync(reservation));
  const fresh = readEnrollment(file);
  assert.notEqual(fresh.secret, JSON.parse(saved).secret);
  assert.equal(fresh.railsUrl, 'https://app.accesslint.com');
  assert.equal(fresh.registered, undefined);
  assert.equal(await renew(), 'worker_unknown');
  assert.deepEqual(readEnrollment(file), fresh);
});

test('active desktops and legacy cleanup records block renewal without changing the pairing', async (t) => {
  const { file, calls, operations, renew, saved, directory } = renewal(t);
  const legacy = join(directory, '../VoiceOverMCP/desktop');
  mkdirSync(legacy, { recursive: true });
  const lease = join(legacy, 'desktop.lease');
  writeFileSync(lease, 'active');
  assert.equal(await renew(), 'busy');
  assert.equal(readFileSync(lease, 'utf8'), 'active');
  rmSync(lease);
  operations.reserve = (path) => ({ ...createVoiceOverReservation(path), idle: () => false });
  assert.equal(await renew(), 'busy');
  assert.equal(readFileSync(file, 'utf8'), saved);
  assert.ok(!calls.includes('pause'));
});

test('failed shutdown or concurrent enrollment changes cannot overwrite guest credentials', async (t) => {
  const { file, operations, renew, saved, reservation } = renewal(t);
  operations.pause = async () => 'recovery_required';
  assert.equal(await renew(), 'recovery_required');
  assert.equal(readFileSync(file, 'utf8'), saved);
  const changed = JSON.stringify({ ...JSON.parse(saved), secret: 'y'.repeat(43) });
  operations.pause = async () => {
    writeFileSync(file, changed);

    return 'paused';
  };
  assert.equal(await renew(), 'recovery_required');
  assert.equal(readFileSync(file, 'utf8'), changed);
  assert.ok(!existsSync(reservation));
});
