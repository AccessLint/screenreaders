import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeFixture } from './runtime-fixture.ts';

const mac = { skip: process.platform !== 'darwin' };
const operationId = '9EE0FC44-C1B9-419F-AD43-BBE7349B3BF3';
const targetId = 'accesslint-voiceover-hosted';
const envelope = { version: 1, operationId, targetId };

function harness(t: TestContext) {
  const { home, root, launcher, calls, payload } = runtimeFixture(t, 'hosted');

  function run(...args: string[]) {
    const reply = spawnSync(launcher, ['hosted', '--jsonl', ...args], {
      env: { HOME: home, TART_HOME: join(home, 'personal-tart') },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.ifError(reply.error);

    return reply;
  }

  function invoke(...args: string[]) {
    const reply = run('1', operationId, ...args);
    assert.equal(reply.stderr, '');
    const events = reply.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));

    return { events, status: reply.status, result: events.at(-1) };
  }

  return { home, root, launcher, run, invoke, calls, payload };
}

test('incompatible setup fails before touching Tart or the lifecycle lock', mac, (t) => {
  const { home, run } = harness(t);
  const reply = run('2', operationId, 'setup');
  assert.equal(reply.status, 2);
  assert.deepEqual(JSON.parse(reply.stdout), {
    ...envelope,
    type: 'failed',
    code: 'incompatible_version',
  });
  assert.equal(existsSync(join(home, 'calls')), false);
  assert.equal(existsSync(join(home, 'Library')), false);
});

test('setup with closed stdin asks for the next permission without requesting it', mac, (t) => {
  const { home, invoke, calls } = harness(t);
  const { status, result, events } = invoke('setup');
  assert.equal(status, 0, JSON.stringify(events));
  assert.deepEqual(result, { ...envelope, type: 'permissionRequired', permission: 'automation' });
  assert.ok(events.some((event) => event.type === 'progress' && event.step === 'installing'));
  assert.doesNotMatch(calls(), /--request|authorize|enroll|accesslint-voiceover-local/);
  const homes = readFileSync(join(home, 'tart-homes'), 'utf8').trimEnd().split('\n');
  assert.deepEqual(
    [...new Set(homes)],
    [join(home, 'Library/Application Support/AccessLint/VoiceOverVM/hosted')],
  );
});

async function interrupt(
  home: string,
  launcher: string,
  ready: (output: string) => boolean,
  args: string[],
) {
  const child = spawn(launcher, ['hosted', '--jsonl', '1', operationId, ...args, '--preview'], {
    env: { HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });
  const closed = once(child, 'close');
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  for (let i = 0; i < 100 && !ready(output); i++) {
    await delay(10);
  }
  assert.ok(ready(output), output);
  child.kill('SIGUSR1');
  const exit = await closed;
  assert.equal(
    existsSync(join(home, 'Library/Application Support/AccessLint/VoiceOverVM/lifecycle.lock')),
    false,
  );

  return { exit, result: JSON.parse(output.trim().split('\n').at(-1) ?? '') };
}

async function cancelSetup(
  home: string,
  launcher: string,
  ready: (output: string) => boolean,
  command = 'setup',
) {
  const { exit, result } = await interrupt(home, launcher, ready, [command]);
  assert.deepEqual(exit, [130, null]);
  assert.deepEqual(result, { ...envelope, type: 'failed', code: 'cancelled' });
}

test('setup streams download progress and allows cancellation and retry', mac, async (t) => {
  const { home, launcher, invoke, calls } = harness(t);
  writeFileSync(join(home, 'slow-clone'), '');
  await cancelSetup(home, launcher, (output) => output.includes('"diskPercent":42'));
  assert.ok(existsSync(join(home, 'clone-interrupted')));
  assert.doesNotMatch(calls(), /^run |^stop |accesslint-voiceover-local/m);
  rmSync(join(home, 'slow-clone'));
  assert.equal(invoke('setup').result.permission, 'automation');
});

test('cancel during downloader startup still interrupts the disk transfer', mac, async (t) => {
  const { home, launcher } = harness(t);
  writeFileSync(join(home, 'slow-start'), '');
  await cancelSetup(
    home,
    launcher,
    (output) => output.length > 0 && existsSync(join(home, 'starting')),
  );
  assert.ok(existsSync(join(home, 'clone-interrupted')));
});

test('cancel while waiting for the guest preserves the managed VM', mac, async (t) => {
  const { home, launcher, invoke, calls } = harness(t);
  assert.equal(invoke('setup').status, 0);
  const before = calls().length;
  writeFileSync(join(home, 'slow-agent'), '');
  await cancelSetup(home, launcher, () => existsSync(join(home, 'waiting')));
  assert.doesNotMatch(calls().slice(before), /^stop |^run |permissions|safaridriver/m);
  assert.equal(invoke('verify').result.permission, 'automation');
});

test('an approval applies to one permission and rechecking never requests another', mac, (t) => {
  const { home, invoke, calls } = harness(t);
  assert.equal(invoke('setup').status, 0);
  const next = join(home, targetId, 'permission');
  const waiting = invoke('authorize', 'automation');
  assert.equal(waiting.result.permission, 'automation');
  assert.match(calls(), /permissions --preview --request automation$/m);
  const before = calls().length;
  writeFileSync(next, 'accessibility');
  assert.deepEqual(invoke('verify').result, {
    ...envelope,
    type: 'permissionRequired',
    permission: 'accessibility',
  });
  writeFileSync(next, 'verified');
  assert.deepEqual(invoke('verify').result, {
    ...envelope,
    type: 'completed',
    cursorVerified: true,
  });
  assert.doesNotMatch(calls().slice(before), /--request|clone |^run |safaridriver|enroll/m);
});

test('live preview checks screen recording before requesting access', mac, (t) => {
  const { home, invoke, calls } = harness(t);
  assert.equal(invoke('setup').status, 0);
  assert.match(calls(), /permissions --preview$/m);
  writeFileSync(join(home, targetId, 'permission'), 'screen-recording');
  assert.equal(invoke('verify').result.permission, 'screen-recording');
  assert.doesNotMatch(calls(), /--request/);
  assert.equal(invoke('authorize', 'screen-recording').status, 0);
  assert.match(calls(), /permissions --preview --request screen-recording$/m);
});

test('connect checks permissions before pairing and only forwards a validated code', mac, (t) => {
  const { home, invoke, calls } = harness(t);
  const guest = join(home, targetId);
  const connect = () => invoke('connect', '--build', '6', '--preview');
  assert.equal(invoke('setup').status, 0);
  assert.equal(connect().result.permission, 'automation');
  assert.doesNotMatch(calls(), / pair$|--request/m);
  writeFileSync(join(guest, 'permission'), 'verified');
  const expiresAt = Date.now() + 300_000;
  writeFileSync(join(guest, 'pairing'), `code ABCD1234 ${expiresAt}\napproved\nready\n`);
  const { status, events } = connect();
  assert.equal(status, 0, JSON.stringify(events));
  const pairing = events.filter((event) => event.type !== 'progress');
  assert.deepEqual(pairing, [
    {
      ...envelope,
      type: 'pairing',
      userCode: 'ABCD1234',
      expiresAt,
      verificationURL: 'https://app.accesslint.com/settings/voiceover_workers',
    },
    { ...envelope, type: 'completed', connected: true },
  ]);
  assert.match(calls(), / pair\n.*-- start .*voiceover-worker 6\n.* wait$/ms);
  assert.doesNotMatch(calls(), /ABCD1234|enroll/);
});

test('pairing failures are redacted and retryable without starting the service', mac, (t) => {
  const { home, invoke } = harness(t);
  const guest = join(home, targetId);
  assert.equal(invoke('setup').status, 0);
  writeFileSync(join(guest, 'permission'), 'verified');
  const pending = `code ABCD1234 ${Date.now() + 300_000}\n`;
  for (const reason of ['denied', 'expired', 'revoked', 'failed']) {
    const code = reason === 'denied' || reason === 'expired' ? pending : '';
    writeFileSync(join(guest, 'pairing'), `${code}${reason}\n`);
    const { result, status } = invoke('connect', '--preview');
    assert.equal(status, 1);
    assert.deepEqual(result, { ...envelope, type: 'failed', code: `pairing_${reason}` });
  }
  writeFileSync(join(guest, 'pairing'), 'private guest data\napproved\nready\n');
  const { result, events } = invoke('connect', '--preview');
  assert.equal(result.code, 'pairing_failed');
  assert.doesNotMatch(JSON.stringify(events), /private guest data/);
  assert.equal(existsSync(join(guest, 'service')), false);
});

test('connect streams the code and allows cancellation before approval', mac, async (t) => {
  const { home, invoke, launcher } = harness(t);
  const guest = join(home, targetId);
  assert.equal(invoke('setup').status, 0);
  writeFileSync(join(guest, 'permission'), 'verified');
  writeFileSync(join(guest, 'pairing'), `code ABCD1234 ${Date.now() + 300_000}\n`);
  await cancelSetup(
    home,
    launcher,
    (output) => output.includes('"userCode":"ABCD1234"'),
    'connect',
  );
  assert.equal(existsSync(join(guest, 'service')), false);
});

test('connect retries an unconfirmed service without pairing or starting it again', mac, (t) => {
  const { home, invoke, calls } = harness(t);
  const guest = join(home, targetId);
  assert.equal(invoke('setup').status, 0);
  writeFileSync(join(guest, 'permission'), 'verified');
  writeFileSync(join(guest, 'pairing'), 'approved\nready\n');
  writeFileSync(join(guest, 'unreachable'), '');
  assert.equal(invoke('connect', '--preview').result.code, 'connection_unconfirmed');
  const before = calls().length;
  rmSync(join(guest, 'unreachable'));
  writeFileSync(join(guest, 'dns-unavailable'), '');
  assert.deepEqual(invoke('connect', '--preview').result, {
    ...envelope,
    type: 'failed',
    code: 'connection_unconfirmed',
    reason: 'dns',
  });
  rmSync(join(guest, 'dns-unavailable'));
  assert.deepEqual(invoke('connect', '--preview').result, {
    ...envelope,
    type: 'completed',
    connected: true,
  });
  writeFileSync(join(guest, 'revoked'), '');
  assert.equal(invoke('connect', '--preview').result.code, 'pairing_revoked');
  const retry = calls().slice(before);
  assert.match(retry, /-- status .* wait$/ms);
  assert.doesNotMatch(retry, / pair$|-- start /m);
});

test('invalid guest output is redacted, and a retry requires fresh verification', mac, (t) => {
  const { home, invoke } = harness(t);
  assert.equal(invoke('setup').status, 0);
  const next = join(home, targetId, 'permission');
  writeFileSync(next, 'verified\nprivate guest data');
  const failed = invoke('verify');
  assert.equal(failed.status, 1);
  assert.deepEqual(failed.events, [
    { ...envelope, type: 'progress', step: 'checking' },
    { ...envelope, type: 'failed', code: 'permission_check_failed' },
  ]);
  writeFileSync(next, 'automation');
  assert.equal(invoke('verify').result.permission, 'automation');
});

test('authorization respects desktop leases and refuses a stopped or replaced guest', mac, (t) => {
  const { home, invoke, calls } = harness(t);
  assert.equal(invoke('setup').status, 0);
  const before = calls().length;
  const guest = join(home, targetId);
  const desktop = join(guest, 'Library/Application Support/AccessLint/ScreenReaderLab/desktop');
  mkdirSync(desktop, { recursive: true });
  writeFileSync(join(desktop, 'desktop.lease'), 'busy');
  const request = () => invoke('authorize', 'automation').result;
  assert.equal(request().code, 'desktop_unavailable');
  assert.equal(readFileSync(join(desktop, 'desktop.lease'), 'utf8'), 'busy');
  writeFileSync(join(guest, 'state'), 'stopped');
  assert.equal(request().code, 'guest_unavailable');
  writeFileSync(join(guest, 'id'), 'unexpected');
  assert.equal(request().code, 'identity_mismatch');
  assert.doesNotMatch(calls().slice(before), /permissions|^run |clone |enroll/m);
});

function installedMac(t: TestContext) {
  const fixture = harness(t);
  const { home, invoke, payload } = fixture;
  const guest = join(home, targetId);
  const config = join(home, 'Library/Application Support/AccessLint/VoiceOverVM');
  const service = join(guest, 'service');
  const workers = '/Users/admin/Library/Application Support/AccessLint/ScreenReaderLab/workers';
  const previous = join(workers, 'a'.repeat(64), 'guest/voiceover-worker');
  const target = join(workers, payload, 'guest/voiceover-worker');
  mkdirSync(config, { recursive: true });
  mkdirSync(guest);
  writeFileSync(join(config, `${targetId}.mac`), 'managed');
  writeFileSync(join(guest, 'id'), 'managed');
  writeFileSync(join(guest, 'state'), 'running');
  writeFileSync(service, previous);
  const sync = (...args: string[]) => invoke('sync', '6', ...args, '--preview');

  return { ...fixture, guest, config, service, previous, target, sync };
}

test(
  'sync validates its arguments before inspecting the Mac and never clones a guest',
  mac,
  (t) => {
    const { home, invoke } = harness(t);
    for (const args of [
      [],
      ['0'],
      ['-1'],
      ['1', '--start', '--resume'],
      ['1', '--renew', '--resume'],
      ['1', '--renew', '--request', 'automation'],
      ['1', '--request', 'bad'],
    ]) {
      assert.equal(invoke('sync', ...args, '--preview').result.code, 'invalid_arguments');
    }
    assert.equal(existsSync(join(home, 'calls')), false);
    assert.deepEqual(invoke('sync', '6', '--preview').result, {
      ...envelope,
      type: 'sync',
      state: 'absent',
    });
    assert.equal(existsSync(join(home, targetId)), false);
  },
);

test('sync respects the host lock and refuses changed or missing VM identities', mac, (t) => {
  const { config, guest, calls, sync } = installedMac(t);
  const lock = join(config, 'lifecycle.lock');
  writeFileSync(lock, `${process.pid}\n`);
  assert.equal(sync().result.code, 'lifecycle_busy');
  assert.ok(existsSync(lock));
  rmSync(lock);
  writeFileSync(join(guest, 'id'), 'other');
  assert.equal(sync('--start').result.code, 'identity_mismatch');
  rmSync(join(config, `${targetId}.mac`));
  assert.equal(sync().result.code, 'identity_mismatch');
  rmSync(guest, { recursive: true });
  mkdirSync(join(config, 'hosted/vms', targetId), { recursive: true });
  assert.equal(sync().result.code, 'identity_mismatch');
  assert.doesNotMatch(calls(), /^(clone|exec|run|stop) /m);
});

test('sync leaves stopped and paused Macs alone until explicitly resumed', mac, (t) => {
  const { guest, service, sync, calls } = installedMac(t);
  rmSync(service);
  writeFileSync(join(guest, 'state'), 'stopped');
  assert.equal(sync().result.state, 'stopped');
  assert.doesNotMatch(calls(), /^run |^exec /m);
  assert.equal(sync('--start').result.state, 'unpaired');
  assert.match(calls(), /^run accesslint-voiceover-hosted$/m);
  writeFileSync(join(guest, 'paired'), '');
  assert.equal(sync().result.state, 'paused');
  assert.doesNotMatch(calls(), /mktemp| sync --build| wait$/m);
  assert.equal(sync('--resume').result.state, 'connected');
  assert.match(calls(), / sync --build 6 --resume$/m);
  assert.doesNotMatch(calls(), /clone |enroll| pair$|--renew/m);
});

test('sync upgrades a missing payload and checks the tunnel without switching again', mac, (t) => {
  const { guest, service, target, sync, calls } = installedMac(t);
  writeFileSync(join(guest, 'dns-unavailable'), '');
  const { events, result } = sync();
  assert.deepEqual(result, {
    ...envelope,
    type: 'failed',
    code: 'connection_unconfirmed',
    reason: 'dns',
  });
  assert.equal(readFileSync(service, 'utf8').trim(), target);
  const steps = events.map((event) => event.step).filter(Boolean);
  assert.deepEqual(steps.slice(-3), ['installing', 'updating', 'connecting']);
  assert.match(calls(), /-- inspect .*mktemp .* sync --build 6\n.* wait$/ms);
  rmSync(join(guest, 'dns-unavailable'));
  const before = calls().length;
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(sync().result, { ...envelope, type: 'sync', state: 'connected' });
  }
  assert.doesNotMatch(calls().slice(before), /mktemp| sync --build/);
  assert.doesNotMatch(calls(), / pair$|--renew|enroll|-- (start|pause) |^(stop|clone|run) /m);
});

test('sync defers for active tests and rechecks permissions before switching', mac, (t) => {
  const { guest, service, previous, sync, calls } = installedMac(t);
  const desktop = join(guest, 'Library/Application Support/AccessLint/ScreenReaderLab/desktop');
  mkdirSync(desktop, { recursive: true });
  const lease = join(desktop, 'desktop.lease');
  writeFileSync(lease, 'active');
  assert.equal(sync().result.state, 'busy');
  assert.equal(readFileSync(lease, 'utf8'), 'active');
  assert.doesNotMatch(calls(), / sync --build/);
  rmSync(lease);
  const response = join(guest, 'sync-result');
  writeFileSync(response, 'busy');
  assert.equal(sync().result.state, 'busy');
  writeFileSync(response, 'accessibility');
  assert.deepEqual(sync().result, {
    ...envelope,
    type: 'permissionRequired',
    permission: 'accessibility',
  });
  assert.equal(readFileSync(service, 'utf8'), previous);
  assert.doesNotMatch(calls(), /--request| wait$/m);
  rmSync(response);
  assert.equal(sync('--request', 'accessibility').result.state, 'connected');
  assert.match(calls(), / sync --build 6 --request accessibility$/m);
  assert.equal(calls().match(/\/usr\/bin\/mktemp/g)?.length, 1);
});

test('desktop recovery reports the blocker and rechecks locks before switching', mac, (t) => {
  const { guest, sync, calls } = installedMac(t);
  const desktop = join(guest, 'Library/Application Support/AccessLint/ScreenReaderLab/desktop');
  mkdirSync(desktop, { recursive: true });
  const lease = join(desktop, 'desktop.lease');
  writeFileSync(lease, 'active');
  const result = join(guest, 'desktop-result');
  for (const code of ['cleanup_safari', 'cleanup_required', 'test_active']) {
    writeFileSync(result, code);
    assert.equal(sync().result.code, code);
    assert.equal(sync('--renew').result.code, code);
  }
  writeFileSync(join(guest, 'revoked'), '');
  assert.equal(sync().result.code, 'pairing_revoked');
  rmSync(join(guest, 'revoked'));
  writeFileSync(result, 'idle');
  assert.equal(sync().result.state, 'busy');
  assert.doesNotMatch(calls(), / sync --build| renew --build/);
  rmSync(lease);
  assert.equal(sync().result.state, 'connected');
});

test('web disconnect is visible during a busy upgrade, before the worker can switch', mac, (t) => {
  const { guest, service, previous, sync, calls, invoke } = installedMac(t);
  const desktop = join(guest, 'Library/Application Support/AccessLint/ScreenReaderLab/desktop');
  mkdirSync(desktop, { recursive: true });
  const lease = join(desktop, 'desktop.lease');
  writeFileSync(lease, 'active');
  assert.equal(sync().result.state, 'busy');
  writeFileSync(join(guest, 'unreachable'), '');
  assert.equal(sync().result.code, 'connection_unconfirmed');
  rmSync(join(guest, 'unreachable'));
  writeFileSync(join(guest, 'revoked'), '');
  assert.equal(sync().result.code, 'pairing_revoked');
  assert.doesNotMatch(calls(), / sync --build| renew | pair$|-- pause /m);
  assert.equal(sync('--renew').result.code, 'desktop_unavailable');
  assert.equal(readFileSync(service, 'utf8'), previous);
  assert.equal(readFileSync(lease, 'utf8'), 'active');
  rmSync(lease);
  assert.equal(sync('--renew').result.state, 'unpaired');
  assert.equal(existsSync(service), false);
  assert.equal(sync().result.state, 'unpaired');
  writeFileSync(join(guest, 'permission'), 'verified');
  assert.equal(invoke('setup').result.cursorVerified, true);
  writeFileSync(join(guest, 'pairing'), `code NEW12345 ${Date.now() + 300_000}\napproved\nready\n`);
  const { events, result } = invoke('connect', '--build', '6', '--preview');
  assert.equal(events.find((event) => event.type === 'pairing').userCode, 'NEW12345');
  assert.equal(result.connected, true);
  assert.equal(sync().result.state, 'connected');
  assert.doesNotMatch(calls(), /^(clone|run|stop) |NEW12345/m);
});

test('renewal rechecks a revoked running or paused Mac and preserves a valid pairing', mac, (t) => {
  const { guest, service, sync, calls, target } = installedMac(t);
  assert.equal(sync().result.state, 'connected');
  writeFileSync(join(guest, 'revoked'), '');
  assert.equal(sync().result.code, 'pairing_revoked');
  rmSync(join(guest, 'revoked'));
  assert.equal(sync('--renew').result.code, 'connection_unconfirmed');
  assert.equal(readFileSync(service, 'utf8').trim(), target);
  rmSync(service);
  writeFileSync(join(guest, 'paired'), '');
  writeFileSync(join(guest, 'revoked'), '');
  assert.equal(sync().result.state, 'paused');
  assert.equal(sync('--resume').result.code, 'pairing_revoked');
  assert.equal(sync('--renew').result.state, 'unpaired');
  assert.doesNotMatch(calls(), / pair$|-- start |enroll/m);
});

test('a disconnect during a worker reservation check replaces the busy result', mac, (t) => {
  const { guest, service, previous, sync } = installedMac(t);
  writeFileSync(join(guest, 'sync-result'), 'busy');
  writeFileSync(join(guest, 'revoked'), '');
  assert.equal(sync().result.code, 'pairing_revoked');
  assert.equal(readFileSync(service, 'utf8'), previous);
});

test('sync reports rollback and recovery failures without leaking guest output', mac, (t) => {
  const { guest, service, previous, sync, calls } = installedMac(t);
  const response = join(guest, 'sync-result');
  for (const code of [
    'worker_unknown',
    'update_failed',
    'update_rolled_back',
    'recovery_required',
    'pairing_revoked',
  ]) {
    writeFileSync(response, code);
    assert.deepEqual(sync().result, { ...envelope, type: 'failed', code });
  }
  writeFileSync(response, 'ready\nprivate guest data');
  const { status, events } = sync();
  assert.equal(status, 1);
  assert.doesNotMatch(JSON.stringify(events), /private guest data/);
  assert.equal(readFileSync(service, 'utf8'), previous);
  assert.doesNotMatch(calls(), / pair$| wait$|--renew|enroll/m);
});

test('a cancelled or damaged update leaves the previous worker running', mac, async (t) => {
  const { home, root, launcher, service, previous, sync, calls } = installedMac(t);
  writeFileSync(join(home, 'slow-agent'), '');
  const { exit, result } = await interrupt(
    home,
    launcher,
    () => existsSync(join(home, 'waiting')),
    ['sync', '6'],
  );
  assert.deepEqual(exit, [130, null]);
  assert.equal(result.code, 'cancelled');
  rmSync(join(home, 'slow-agent'));
  writeFileSync(join(root, 'guest/voiceover-worker'), 'damaged');
  assert.equal(sync().result.code, 'update_failed');
  assert.equal(readFileSync(service, 'utf8'), previous);
  assert.doesNotMatch(calls(), / sync --build|-- pause |-- start | wait$/m);
});

test(
  'sync recovers an interrupted switch and defers cancellation during replacement',
  mac,
  async (t) => {
    const { home, guest, service, target, launcher, sync } = installedMac(t);
    rmSync(service);
    writeFileSync(join(guest, 'paired'), '');
    writeFileSync(join(guest, 'recovery'), '');
    writeFileSync(join(guest, 'slow-switch'), '');
    const { exit, result } = await interrupt(
      home,
      launcher,
      () => existsSync(join(guest, 'switching')),
      ['sync', '6'],
    );
    assert.deepEqual(exit, [0, null]);
    assert.deepEqual(result, { ...envelope, type: 'sync', state: 'connected' });
    assert.equal(readFileSync(service, 'utf8').trim(), target);
    assert.equal(sync().result.state, 'connected');
  },
);

test(
  'service inspection verifies the loaded program and records the highest matching build',
  mac,
  (t) => {
    const { host, home, payload } = runtimeFixture(t, 'hosted');
    const root = join(home, 'Library/Application Support/AccessLint/ScreenReaderLab');
    const agents = join(home, 'Library/LaunchAgents');
    const label = 'com.accesslint.voiceover.hosted';
    const plist = join(agents, `${label}.plist`);
    const pending = join(root, 'worker-update.json');
    const record = join(root, 'worker-build.json');
    mkdirSync(agents, { recursive: true });

    function install(digest: string) {
      const guest = join(root, 'workers', digest, 'guest');
      const path = join(guest, 'voiceover-worker');
      mkdirSync(guest, { recursive: true });
      writeFileSync(path, '', { mode: 0o700 });

      return path;
    }

    const previous = install('a'.repeat(64));
    const target = install(payload);
    function inspect(program = '', build = 6) {
      const result = spawnSync('/bin/bash', ['-s', '--', 'inspect', target, String(build)], {
        env: { HOME: home, PROGRAM: program },
        input: `launchctl() {
        [[ "$1" = print && -n "$PROGRAM" ]] || return 1
        printf '  program = %s\\n  state = running\\n  pid = 123\\n' "$PROGRAM"
      }
      ${readFileSync(join(host, 'hosted-service.sh'), 'utf8')}`,
        encoding: 'utf8',
        timeout: 3000,
      });
      assert.equal(result.status, 0, result.stderr);

      return result.stdout.trim();
    }

    assert.equal(inspect(), 'unpaired');
    writeFileSync(join(root, 'enrollment.json'), JSON.stringify({ registered: true }));
    assert.equal(inspect(), 'paused');
    writeFileSync(pending, '{}');
    assert.equal(inspect(), 'recover');
    rmSync(pending);
    writeFileSync(plist, JSON.stringify({ Label: label, ProgramArguments: [previous, 'serve'] }));
    assert.equal(inspect(previous), 'upgrade');
    assert.equal(inspect(target), 'worker_unknown');
    assert.equal(existsSync(record), false);
    writeFileSync(
      plist,
      JSON.stringify({ Label: label, Program: previous, ProgramArguments: [target, 'serve'] }),
    );
    assert.equal(inspect(target), 'worker_unknown');
    writeFileSync(plist, JSON.stringify({ Label: label, ProgramArguments: [target, 'serve'] }));
    assert.equal(inspect(target), 'current');
    assert.equal(inspect(target, 5), 'current');
    assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), { build: 6, digest: payload });
    rmSync(target);
    assert.equal(inspect(target), 'worker_unknown');
    writeFileSync(join(agents, 'homebrew.mxcl.voiceover-mcp.plist'), '');
    assert.equal(inspect(), 'worker_unknown');
  },
);
