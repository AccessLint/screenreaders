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
  const { home, launcher, calls } = runtimeFixture(t, 'hosted');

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

  return { home, launcher, run, invoke, calls };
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

async function cancelSetup(
  home: string,
  launcher: string,
  ready: (output: string) => boolean,
  command = 'setup',
) {
  const child = spawn(launcher, ['hosted', '--jsonl', '1', operationId, command, '--preview'], {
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
  assert.deepEqual(await closed, [130, null]);
  assert.deepEqual(JSON.parse(output.trim().split('\n').at(-1) ?? ''), {
    ...envelope,
    type: 'failed',
    code: 'cancelled',
  });
  assert.equal(
    existsSync(join(home, 'Library/Application Support/AccessLint/VoiceOverVM/lifecycle.lock')),
    false,
  );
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
  const connect = () => invoke('connect', '--preview');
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
  assert.match(calls(), / pair\n.*-- start .* wait$/ms);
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
