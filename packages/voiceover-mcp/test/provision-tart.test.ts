import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../deploy/provision-tart.sh', import.meta.url));
const local = 'accesslint-voiceover-local';
const mac = { skip: process.platform !== 'darwin' };

function harness(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'voiceover-vm-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const tart = join(home, 'tart');
  copyFileSync(new URL('./fake-tart.sh', import.meta.url), tart);
  chmodSync(tart, 0o700);
  writeFileSync(
    join(home, 'ssh'),
    `#!/bin/bash
set -eu
test ! -e "$HOME/Library/Application Support/AccessLint/VoiceOverVM/lifecycle.lock"
/usr/bin/ssh -G "$@" > "$HOME/ssh-config"
if [[ -e "$HOME/ssh-failure" ]]; then exit 255; fi
`,
    { mode: 0o700 },
  );
  const env = {
    HOME: home,
    PATH: `${home}:/usr/bin:/bin`,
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

  function interactiveSetup() {
    const result = spawnSync('/usr/bin/script', ['-q', '/dev/null', '/bin/bash', script, 'setup'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);

    return result.stdout;
  }

  return { home, run, ok, calls, input, interactiveSetup };
}

test(
  'stdio starts the managed VM without a preconfigured URL and preserves both streams',
  mac,
  (t) => {
    const { home, run, ok, input, calls } = harness(t);
    assert.notEqual(run('mcp', 'https://fixture.test/').status, 0);
    assert.equal(existsSync(join(home, 'calls')), false);
    const missing = run('mcp');
    assert.notEqual(missing.status, 0);
    assert.equal(missing.stdout, '');
    assert.match(missing.stderr, /voiceover-vm setup/);
    assert.notEqual(run('configure', 'https://fixture.test/').status, 0);
    assert.equal(calls(), `get ${local}\n`);
    ok('setup');
    ok('setup');
    ok('stop');
    assert.equal(ok('mcp'), input);
    assert.equal(ok('mcp'), input);
    ok('doctor');
    assert.match(
      calls(),
      /clone ghcr\.io\/cirruslabs\/macos-golden-gate-base@sha256:[a-f0-9]{64} /,
    );
    assert.equal(calls().match(/^clone /gm)?.length, 1);
    assert.match(calls(), new RegExp(`exec -i ${local} /opt/homebrew/bin/voiceover-mcp stdio`));
    assert.doesNotMatch(calls(), /enroll|services|cloudflared|--test-url/);
  },
);

test('doctor and setup reuse a managed VM without replacing it', mac, (t) => {
  const { home, ok, calls, input } = harness(t);
  ok('setup');
  ok('start');
  ok('stop');
  const config = join(home, 'Library/Application Support/AccessLint/VoiceOverVM');
  const identity = readFileSync(join(config, local + '.mac'), 'utf8');
  const previous = calls().length;
  ok('doctor');
  ok('setup');
  assert.equal(ok('mcp'), input);
  const log = calls().slice(previous);
  assert.doesNotMatch(log, /^clone |^rename /m);
  assert.equal(log.match(/^run accesslint-voiceover-local$/gm)?.length, 1);
  assert.equal(log.match(/voiceover-mcp verify$/gm)?.length, 2);
  assert.equal(readFileSync(join(config, local + '.mac'), 'utf8'), identity);
  assert.deepEqual(readdirSync(config), [local + '.mac']);
});

test('a failed identity check never replaces the working VM', mac, (t) => {
  const { home, ok, run, calls } = harness(t);
  ok('setup');
  ok('start');
  const previous = calls().length;
  writeFileSync(join(home, local, 'id'), 'unexpected');
  for (const command of ['doctor', 'setup']) {
    assert.match(run(command).stderr, /identity/);
  }
  assert.notEqual(run('setup', '--unknown').status, 0);
  assert.doesNotMatch(calls().slice(previous), /^clone |^rename /m);
});

test('stop persists the relaunch block before stopping', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  const preferences = (vm: string) =>
    join(home, vm, 'Library/Preferences/com.apple.loginwindow.plist');
  ok('setup');
  ok('start');
  writeFileSync(join(home, local, 'write-failed'), '');
  assert.match(run('stop').stderr, /app restoration/);
  assert.doesNotMatch(calls(), new RegExp(`^stop ${local}$`, 'm'));
  rmSync(join(home, local, 'write-failed'));
  ok('stop');
  assert.equal(JSON.parse(readFileSync(preferences(local), 'utf8')).TALBlockSavingAndLaunch, true);
});

test(
  'regular Safari blocks doctor and MCP before stdio while automation Safari can be reused',
  mac,
  (t) => {
    const { home, run, ok, calls, input } = harness(t);
    ok('setup');
    ok('start');
    const previous = calls().length;
    const processes = join(home, local, 'processes');
    const safari = 'Safari /System/Applications/Safari.app/Contents/MacOS/Safari';
    writeFileSync(processes, `${safari}\n`);
    for (const command of ['doctor', 'mcp']) {
      const result = run(command);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Quit Safari in accesslint-voiceover-local/);
      assert.doesNotMatch(calls().slice(previous), /voiceover-mcp stdio/);
    }
    writeFileSync(processes, `${safari} -ApplePersistenceIgnoreStateQuietly YES --automation\n`);
    assert.equal(ok('mcp'), input);
  },
);

test('setup starts VoiceOver once and resumes without relaunching it', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  writeFileSync(join(home, 'slow-launch'), '');
  writeFileSync(join(home, 'pending'), '');
  const pending = run('setup');
  assert.equal(pending.status, 1);
  assert.match(pending.stderr, /permissions/);
  assert.doesNotMatch(pending.stderr, /password/);
  assert.doesNotMatch(calls(), /authorize/);
  assert.match(
    calls(),
    /defaults write com.apple.VoiceOverTraining doNotShowSplashScreen -bool true/,
  );
  assert.match(calls(), new RegExp(`exec ${local} /usr/bin/open -b com.apple.VoiceOver$`, 'm'));
  rmSync(join(home, 'pending'));
  ok('setup');
  assert.equal(calls().match(/open -b com.apple.VoiceOver$/gm)?.length, 1);
  assert.equal(calls().match(/^clone /gm)?.length, 1);
});

test('interactive setup hands approval to the guest worker', mac, (t) => {
  const { home, interactiveSetup, ok, calls } = harness(t);
  writeFileSync(join(home, 'pending'), '');
  const output = interactiveSetup();
  assert.match(output, /default username and password are both 'admin'/);
  assert.match(output, /Never enter your Mac's password in the VM/);
  assert.match(output, /VoiceOver is ready/);
  assert.doesNotMatch(output, /Press Return|Private speech/);
  assert.equal(calls().match(/voiceover-mcp authorize$/gm)?.length, 1);
  ok('start');
});

test('forward validates one TCP port before consulting Tart', mac, (t) => {
  const { home, run, ok } = harness(t);
  assert.match(ok('--help'), /voiceover-vm forward PORT/);
  for (const args of [
    [],
    ['0'],
    ['-1'],
    ['65536'],
    ['03000'],
    ['1+2'],
    ['3000:80'],
    ['3000', '4000'],
  ]) {
    const result = run('forward', ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: voiceover-vm forward PORT/);
  }
  assert.equal(existsSync(join(home, 'calls')), false);
  assert.equal(existsSync(join(home, 'ssh-config')), false);
});

test('forward starts the local VM and leaves it available for MCP', mac, (t) => {
  const { home, run, ok, calls, input } = harness(t);
  assert.match(run('forward', '3000').stderr, /voiceover-vm setup/);
  ok('setup');
  ok('stop');
  const result = run('forward', '3000');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /http:\/\/127\.0\.0\.1:3000\//);
  const config = readFileSync(join(home, 'ssh-config'), 'utf8');
  assert.match(config, /^user admin$/m);
  assert.match(config, /^hostname 192\.0\.2\.42$/m);
  assert.match(config, /^sessiontype none$/m);
  assert.match(config, /^exitonforwardfailure yes$/m);
  assert.match(config, /^stricthostkeychecking ask$/m);
  assert.match(config, /^hostkeyalias accesslint-voiceover-local-/m);
  assert.deepEqual(config.match(/^remoteforward .+$/gm), [
    'remoteforward [127.0.0.1]:3000 [localhost]:3000',
  ]);
  assert.doesNotMatch(calls(), /enroll|services|cloudflared/);
  assert.match(calls(), new RegExp(`ip ${local} --resolver=agent --wait=30`));
  assert.equal(ok('mcp'), input);
  ok('forward', '65535');
  assert.match(readFileSync(join(home, 'ssh-config'), 'utf8'), /:65535 .*:65535$/m);
  assert.equal(calls().match(/^clone /gm)?.length, 1);
});

test('forward refuses enrolled VMs and propagates lookup and SSH failures', mac, (t) => {
  const { home, run, ok } = harness(t);
  ok('setup');
  ok('start');
  const directory = join(home, local, 'Library/Application Support/AccessLint/VoiceOverMCP');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'enrollment.json'), '{}');
  assert.match(run('forward', '3000').stderr, /dedicated local VM/);
  rmSync(join(directory, 'enrollment.json'));
  writeFileSync(join(home, 'no-ip'), '');
  assert.match(run('forward', '3000').stderr, /IP address/);
  assert.equal(existsSync(join(home, 'ssh-config')), false);
  rmSync(join(home, 'no-ip'));
  writeFileSync(join(home, 'ssh-failure'), '');
  assert.equal(run('forward', '3000').status, 255);
  ok('stop');
});

test('doctor flags a worker that cannot start stdio', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  ok('setup');
  writeFileSync(join(home, 'broken-stdio'), '');
  const result = run('doctor');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stdio/);
  assert.match(calls(), /voiceover-mcp stdio$/m);
  rmSync(join(home, 'broken-stdio'));
  ok('doctor');
});

test('reset preserves the working VM after cleanup', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  ok('setup');
  ok('start');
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
