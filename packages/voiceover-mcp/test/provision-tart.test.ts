import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../deploy/provision-tart.sh', import.meta.url));
const template = 'accesslint-voiceover-template';
const local = 'accesslint-voiceover-local';
const fixture = 'https://fixture.test/checkout?a=1&b=2#payment';
const mac = { skip: process.platform !== 'darwin' };

function harness(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'voiceover-vm-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const tart = join(home, 'tart');
  copyFileSync(new URL('./fake-tart.sh', import.meta.url), tart);
  chmodSync(tart, 0o700);
  const env = {
    HOME: home,
    PATH: `${home}:/usr/bin:/bin`,
    EXPECTED_URL: fixture,
  };
  const input = '{"jsonrpc":"2.0","id":1}\n';

  function run(...args: string[]) {
    const result = spawnSync('/bin/bash', [script, ...args], {
      env,
      input,
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.ifError(result.error);

    return result;
  }

  function ok(...args: string[]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);

    return result.stdout;
  }

  const calls = () => readFileSync(join(home, 'calls'), 'utf8');

  return { home, run, ok, calls, input };
}

test(
  'stdio requires a private URL, starts a separate clone and preserves both streams',
  mac,
  (t) => {
    const { home, run, ok, input, calls } = harness(t);
    assert.notEqual(run('mcp').status, 0);
    for (const url of ['', 'file:///tmp/index', 'https://user:secret@fixture.test', 'https://']) {
      assert.notEqual(run('configure', url).status, 0);
    }
    assert.match(calls(), /^(get (mcp|configure)\n)+$/);
    ok('configure', fixture);
    const config = join(home, 'Library/Application Support/AccessLint/VoiceOverVM/url');
    assert.equal(statSync(config).mode & 0o777, 0o600);
    assert.equal(run('mcp').stdout, '');
    ok('setup');
    ok('setup');
    assert.equal(readFileSync(join(home, template, 'state'), 'utf8').trim(), 'stopped');
    assert.equal(ok('mcp'), input);
    assert.equal(ok('mcp'), input);
    ok('doctor');
    assert.match(
      calls(),
      /clone ghcr\.io\/cirruslabs\/macos-golden-gate-base@sha256:[a-f0-9]{64} /,
    );
    assert.equal(calls().match(/^clone /gm)?.length, 2);
    assert.match(calls(), new RegExp(`exec -i ${local} /opt/homebrew/bin/voiceover-mcp stdio`));
    assert.doesNotMatch(calls(), /enroll|services|cloudflared/);
    ok('configure', '--clear');
    assert.equal(existsSync(config), false);
    assert.notEqual(run('mcp').status, 0);
  },
);

test('doctor checks that the guest worker can open its stdio transport for the URL', mac, (t) => {
  const { run, ok, calls } = harness(t);
  ok('setup');
  ok('configure', 'https://999.999.999.999/');
  const result = run('doctor');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /configured test URL/);
  assert.match(calls(), /stdio --test-url https:\/\/999\.999\.999\.999\//);
  ok('configure', fixture);
  ok('doctor');
});

test('a legacy VM name cannot trigger a local reset', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  ok('setup');
  ok('start');
  const legacy = join(home, 'reset');
  mkdirSync(legacy);
  writeFileSync(join(legacy, 'state'), 'stopped');
  writeFileSync(join(legacy, 'id'), 'existing');
  const result = run('reset');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tart rename/);
  assert.doesNotMatch(calls(), /rename |stop accesslint-voiceover-local/);
  ok('--renew', 'reset');
  assert.match(calls(), /exec reset .* enroll --renew/);
});

test('an incomplete or enrolled template cannot supply a local or hosted clone', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  writeFileSync(join(home, 'pending'), '');
  assert.notEqual(run('setup').status, 0);
  assert.notEqual(run('start').status, 0);
  assert.notEqual(run('--from-template', 'hosted').status, 0);
  rmSync(join(home, 'pending'));
  const directory = join(home, template, 'Library/Application Support/AccessLint/VoiceOverMCP');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'enrollment.json'), '{}');
  assert.notEqual(run('setup').status, 0);
  assert.notEqual(run('start').status, 0);
  rmSync(join(directory, 'enrollment.json'));
  ok('setup');
  ok('--from-template', 'hosted', 'https://rails.test');
  assert.match(calls(), /exec hosted .* enroll --rails-url https:\/\/rails.test/);
  assert.match(calls(), /exec hosted .* services start/);
  assert.match(calls(), /exec hosted .* wait/);
  assert.notEqual(run('--from-template', 'hosted').status, 0);
  assert.notEqual(run(template).status, 0);
  assert.notEqual(run(template.toUpperCase()).status, 0);
  assert.notEqual(run('--renew', local).status, 0);
  assert.doesNotMatch(calls(), new RegExp(`exec ${template} .* (enroll|services)`));
});

test('updates leave the local clone alone and reset preserves it after cleanup', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  ok('setup');
  ok('start');
  ok('update');
  assert.match(calls(), new RegExp(`exec ${template} .* upgrade accesslint/tap/voiceover-mcp`));
  assert.doesNotMatch(calls(), new RegExp(`stop ${local}`));
  const directory = join(
    home,
    local,
    'Library/Application Support/AccessLint/VoiceOverMCP/desktop',
  );
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'desktop.lease'), 'active');
  assert.notEqual(run('reset').status, 0);
  assert.notEqual(run('stop').status, 0);
  assert.doesNotMatch(calls(), /rename /);
  rmSync(join(directory, 'desktop.lease'));
  ok('reset');
  assert.match(calls(), new RegExp(`rename ${local} ${local}-backup-`));
  ok('stop');
  writeFileSync(join(home, local, 'id'), 'other');
  assert.notEqual(run('start').status, 0);
});

test('legacy local, enrollment and renewal commands keep separate service behavior', mac, (t) => {
  const { ok, calls } = harness(t);
  ok('--local', 'dedicated');
  assert.doesNotMatch(calls(), /enroll|services/);
  ok('hosted');
  ok('--renew', 'hosted');
  assert.match(calls(), /exec hosted .* enroll --renew/);
  assert.match(calls(), /exec hosted .* services restart/);
});
