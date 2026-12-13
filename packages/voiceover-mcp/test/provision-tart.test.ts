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
const template = 'accesslint-voiceover-template';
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
  'stdio starts a separate clone without a preconfigured URL and preserves both streams',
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
    assert.equal(calls(), `get mcp\nget ${local}\n`);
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
    assert.doesNotMatch(calls(), /enroll|services|cloudflared|--test-url/);
    assert.equal(
      existsSync(join(home, 'Library/Application Support/AccessLint/VoiceOverVM/url')),
      false,
    );
  },
);

test('doctor and setup reuse a managed VM without a template or template metadata', mac, (t) => {
  const { home, ok, calls, input } = harness(t);
  ok('setup');
  ok('start');
  ok('stop');
  const config = join(home, 'Library/Application Support/AccessLint/VoiceOverVM');
  const identity = readFileSync(join(config, local + '.mac'), 'utf8');
  rmSync(join(home, template), { recursive: true });
  for (const file of ['ready', 'preview-ready', 'base', template + '.mac']) {
    rmSync(join(config, file));
  }
  const previous = calls().length;
  ok('doctor');
  ok('setup');
  assert.equal(ok('mcp'), input);
  const log = calls().slice(previous);
  assert.doesNotMatch(log, /accesslint-voiceover-template|^clone |^rename |brew /m);
  assert.equal(log.match(/^run accesslint-voiceover-local$/gm)?.length, 1);
  assert.equal(log.match(/voiceover-mcp authorize$/gm)?.length, 2);
  assert.equal(log.match(/voiceover-mcp authorize-preview$/gm)?.length, 2);
  assert.equal(readFileSync(join(config, local + '.mac'), 'utf8'), identity);
  assert.deepEqual(readdirSync(config), [local + '.mac']);
  ok('setup', '--template');
  assert.ok(existsSync(join(config, 'ready')));
  assert.equal(readFileSync(join(config, local + '.mac'), 'utf8'), identity);
});

test('a failed local check never triggers template setup', mac, (t) => {
  const { home, ok, run, calls } = harness(t);
  ok('setup');
  ok('start');
  rmSync(join(home, template), { recursive: true });
  const previous = calls().length;
  writeFileSync(join(home, local, 'id'), 'unexpected');
  for (const command of ['doctor', 'setup']) {
    assert.match(run(command).stderr, /identity/);
  }
  assert.notEqual(run('setup', '--unknown').status, 0);
  assert.doesNotMatch(calls().slice(previous), /accesslint-voiceover-template|^clone |^rename /m);
});

test('template and existing clone persist the relaunch block before stopping', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  const preferences = (vm: string) =>
    join(home, vm, 'Library/Preferences/com.apple.loginwindow.plist');
  ok('setup');
  assert.equal(
    JSON.parse(readFileSync(preferences(template), 'utf8')).TALBlockSavingAndLaunch,
    true,
  );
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
    const processes = join(home, local, 'processes');
    const safari = 'Safari /System/Applications/Safari.app/Contents/MacOS/Safari';
    writeFileSync(processes, `${safari}\n`);
    for (const command of ['doctor', 'mcp']) {
      const result = run(command);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Quit Safari in accesslint-voiceover-local/);
      assert.doesNotMatch(calls(), /voiceover-mcp stdio/);
    }
    writeFileSync(processes, `${safari} -ApplePersistenceIgnoreStateQuietly YES --automation\n`);
    assert.equal(ok('mcp'), input);
  },
);

test('setup starts VoiceOver in the template once and resumes without relaunching it', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  writeFileSync(join(home, 'slow-launch'), '');
  writeFileSync(join(home, 'pending'), '');
  const pending = run('setup');
  assert.equal(pending.status, 1);
  assert.match(pending.stderr, /allow AccessLint VoiceOver Observer/);
  assert.doesNotMatch(pending.stderr, /password/);
  assert.doesNotMatch(calls(), /authorize/);
  assert.match(
    calls(),
    /defaults write com.apple.VoiceOverTraining doNotShowSplashScreen -bool true/,
  );
  assert.match(calls(), new RegExp(`exec ${template} /usr/bin/open -b com.apple.VoiceOver$`, 'm'));
  rmSync(join(home, 'pending'));
  ok('setup');
  ok('update');
  assert.equal(calls().match(/open -b com.apple.VoiceOver$/gm)?.length, 1);
  assert.equal(calls().match(/^clone /gm)?.length, 1);
});

test(
  'setup requires a real observer read before cloning and keeps speech in the guest',
  mac,
  (t) => {
    const { home, run, ok, calls } = harness(t);
    writeFileSync(join(home, 'scripting-off'), '');
    const incomplete = run('setup');
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /Allow VoiceOver to be controlled with AppleScript/);
    assert.notEqual(run('start').status, 0);
    assert.doesNotMatch(calls(), /authorize|^stop /m);
    rmSync(join(home, 'scripting-off'));
    writeFileSync(join(home, 'invalid-observation'), '');
    assert.equal(run('setup').status, 1);
    assert.notEqual(run('start').status, 0);
    rmSync(join(home, 'invalid-observation'));
    const resumed = run('setup');
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.doesNotMatch(resumed.stdout + resumed.stderr, /Private speech/);
    ok('start');
  },
);

test(
  'interactive setup waits for approvals without asking for Return or repeatedly prompting',
  mac,
  (t) => {
    const { home, interactiveSetup, ok, calls } = harness(t);
    writeFileSync(join(home, 'pending'), '');
    writeFileSync(join(home, 'scripting-off'), '');
    writeFileSync(join(home, 'recording-pending'), '');
    const output = interactiveSetup();
    assert.match(output, /Screen Recording/);
    assert.equal(calls().match(/voiceover-mcp authorize-preview/g)?.length, 1);
    assert.match(output, /default username and password are both 'admin'/);
    assert.match(output, /System Settings.*VM password.*'admin'/);
    assert.match(output, /Never enter your Mac's password in the VM/);
    assert.match(output, /template is ready/);
    assert.doesNotMatch(output, /Press Return|Private speech/);
    assert.equal(calls().match(/voiceover-mcp authorize$/gm)?.length, 1);
    assert.equal(calls().match(/open -b com.apple.VoiceOverUtility/g)?.length, 1);
    assert.doesNotMatch(interactiveSetup(), /password/);
    ok('start');
  },
);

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

test('forward starts the local clone and leaves it available for MCP', mac, (t) => {
  const { home, run, ok, calls, input } = harness(t);
  assert.match(run('forward', '3000').stderr, /voiceover-vm setup/);
  ok('setup');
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
  assert.doesNotMatch(calls(), /enroll|services|cloudflared|stdio/);
  assert.match(calls(), new RegExp(`ip ${local} --resolver=agent --wait=30`));
  assert.equal(ok('mcp'), input);
  ok('forward', '65535');
  assert.match(readFileSync(join(home, 'ssh-config'), 'utf8'), /:65535 .*:65535$/m);
  assert.equal(calls().match(/^clone /gm)?.length, 2);
});

test('forward refuses enrolled clones and propagates lookup and SSH failures', mac, (t) => {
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

test('doctor flags a worker that requires an upfront URL', mac, (t) => {
  const { home, run, ok, calls } = harness(t);
  ok('setup');
  writeFileSync(join(home, 'old-worker'), '');
  const result = run('doctor');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /upgrade it in place/);
  assert.match(calls(), /voiceover-mcp stdio$/m);
  rmSync(join(home, 'old-worker'));
  ok('doctor');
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
