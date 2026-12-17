import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createVoiceOverReservation } from '@accesslint/voiceover';
import { syncWorker } from '../src/worker-sync.ts';

const digest = 'a'.repeat(64);

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'worker sync '));
  const directory = join(home, 'Library/Application Support/AccessLint/ScreenReaderLab');
  const file = join(directory, 'enrollment.json');
  const root = join(directory, 'workers', digest);
  const reservation = join(directory, 'desktop/desktop.lease');
  const saved = JSON.stringify({
    railsUrl: 'https://rails.test',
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
    assert.ok(existsSync(reservation));
    assert.equal(String(url), 'https://rails.test/api/v1/voiceover_worker/tunnel');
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

  return { calls, sync, response, directory, operations, reservation };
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
