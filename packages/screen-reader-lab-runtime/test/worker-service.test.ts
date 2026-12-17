import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { pauseWorker, switchWorker } from '../src/worker-service.ts';

function hash(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function fixture(t: TestContext, operation: 'switch' | 'pause' = 'switch') {
  const library = realpathSync(mkdtempSync(join(tmpdir(), 'Screen Reader Lab ')));
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const directory = join(library, 'Application Support/AccessLint/ScreenReaderLab');
  const agents = join(library, 'LaunchAgents');
  const workers = join(directory, 'workers');
  const label = 'com.accesslint.voiceover.hosted';
  const plist = join(agents, `${label}.plist`);
  const journal = join(directory, 'worker-update.json');
  const record = join(directory, 'worker-build.json');
  const log = join(library, 'Logs/AccessLint/screen-reader-lab-hosted.log');
  mkdirSync(agents);
  mkdirSync(join(library, 'Logs/AccessLint'), { recursive: true });
  function worker(id: string) {
    return join(workers, id, 'guest/voiceover-worker');
  }
  function install(contents: string) {
    const manifest = `${hash(contents)}  guest/voiceover-worker\n`;
    const id = hash(manifest);
    mkdirSync(join(workers, id, 'guest'), { recursive: true });
    writeFileSync(join(workers, id, 'payload.sha256'), manifest);
    writeFileSync(worker(id), contents, { mode: 0o700 });

    return id;
  }
  const old = install('old');
  const target = { build: 8, digest: install('new') };
  const service = {
    loaded: old as string | null,
    exited: false,
    bootoutFails: false,
    tunnelPolls: 0,
    unavailable: new Set<string>(),
    broken: new Set<string>(),
    events: [] as string[],
  };
  function configure(id: string) {
    service.loaded = id;
    writeFileSync(
      plist,
      JSON.stringify({
        Label: label,
        ProgramArguments: [worker(id), 'serve'],
        LimitLoadToSessionType: 'Aqua',
        RunAtLoad: true,
        KeepAlive: { SuccessfulExit: false },
        ExitTimeOut: 60,
        StandardOutPath: log,
        StandardErrorPath: log,
      }),
    );
  }
  configure(old);
  writeFileSync(record, JSON.stringify({ build: 7, digest: old }));

  function run(file: string, args: string[], input?: string, cwd?: string): string {
    switch (file) {
      case '/usr/bin/plutil':
        if (process.platform === 'darwin') {
          return execFileSync(file, args, { input, encoding: 'utf8' });
        }

        return input ?? readFileSync(plist, 'utf8');
      case '/usr/bin/shasum':
        return execFileSync(file, args, { cwd, encoding: 'utf8', stdio: 'pipe' });
      case '/bin/launchctl': {
        if (args[0] === 'print') {
          if (service.loaded && service.exited) {
            return `  program = ${worker(service.loaded)}\n`;
          }

          return service.loaded ? `  program = ${worker(service.loaded)}\n  pid = 1234\n` : '';
        }

        if (args[0] === 'kickstart') {
          service.events.push('kickstart');
          service.exited = false;

          return '';
        }

        if (operation === 'switch' && !existsSync(journal)) {
          throw new Error('Missing journal');
        }

        if (args[0] === 'bootout') {
          service.events.push(`stop ${service.loaded}`);
          if (service.bootoutFails) {
            throw new Error('Could not unload');
          }
          service.loaded = null;

          return '';
        }
        const data = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]));
        const id = data.ProgramArguments[0].split('/').at(-3);
        service.events.push(`start ${id}`);
        if (service.loaded || service.broken.has(id)) {
          throw new Error('Could not start');
        }
        service.loaded = id;

        return '';
      }
      case '/bin/ps':
        if (service.tunnelPolls-- > 0) {
          service.events.push('draining');

          return ` 1235 ${workers}/${old}/guest/bin/cloudflared\n`;
        }

        return ` ${process.pid} ${workers}/${target.digest}/runtime/bun\n`;
      case '/usr/sbin/lsof':
        return service.loaded && !service.unavailable.has(service.loaded) ? '1234\n' : '';
      default:
        throw new Error(file);
    }
  }
  const sync = (resume = false) =>
    switchWorker({ ...target, directory, resume }, run, async () => {});

  const pause = () => pauseWorker({ ...target, directory }, run, async () => {});

  return {
    service,
    configure,
    worker,
    target,
    old,
    plist,
    journal,
    record,
    sync,
    agents,
    library,
    pause,
  };
}

test('updates a staged payload only after the old tunnel exits and does not restart it twice', async (t) => {
  const { service, old, target, sync, journal, record } = fixture(t);
  service.tunnelPolls = 2;
  assert.equal(await sync(), 'ready');
  assert.equal(await sync(), 'ready');
  assert.deepEqual(service.events, [
    `stop ${old}`,
    'draining',
    'draining',
    `start ${target.digest}`,
  ]);
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), target);
  assert.ok(!existsSync(journal));
});

test('resume after interrupted first pairing creates the missing service directories', async (t) => {
  const { service, sync, agents, library, record } = fixture(t);
  service.loaded = null;
  rmSync(agents, { recursive: true });
  rmSync(join(library, 'Logs/AccessLint'), { recursive: true });
  rmSync(record);
  assert.equal(await sync(true), 'ready');
});

test('a loaded worker that exited is started once without unloading a running job', async (t) => {
  const { service, sync, configure, target } = fixture(t);
  configure(target.digest);
  service.exited = true;
  assert.equal(await sync(), 'ready');
  assert.equal(await sync(), 'ready');
  assert.deepEqual(service.events, ['kickstart']);
});

test('paused service requires consent, failed resume returns to paused', async (t) => {
  const { service, sync, plist, target, journal } = fixture(t);
  service.loaded = null;
  rmSync(plist);
  assert.equal(await sync(), 'paused');
  service.broken.add(target.digest);
  assert.equal(await sync(true), 'update_failed');
  assert.ok(!existsSync(plist) && !existsSync(journal));
  service.broken.clear();
  assert.equal(await sync(true), 'ready');
  assert.equal(service.loaded, target.digest);
});

test('refuses unknown payloads, downgrades, changed launch jobs and symlinks without bootout', async (t) => {
  const { service, old, sync, plist, record, worker, target } = fixture(t);
  rmSync(record);
  assert.equal(await sync(), 'worker_unknown');
  writeFileSync(record, JSON.stringify({ build: 9, digest: old }));
  assert.equal(await sync(), 'worker_unknown');
  writeFileSync(record, JSON.stringify({ build: 7, digest: old }));
  service.loaded = target.digest;
  assert.equal(await sync(), 'worker_unknown');
  service.loaded = old;
  const definition = JSON.parse(readFileSync(plist, 'utf8'));
  writeFileSync(plist, JSON.stringify({ ...definition, Program: worker(target.digest) }));
  assert.equal(await sync(), 'worker_unknown');
  rmSync(plist);
  symlinkSync(worker(old), plist);
  assert.equal(await sync(), 'worker_unknown');
  assert.deepEqual(service.events, []);
});

test('a damaged previous worker prevents a destructive switch', async (t) => {
  const { service, sync, worker, old, journal } = fixture(t);
  writeFileSync(worker(old), 'damaged');
  assert.equal(await sync(), 'update_failed');
  assert.deepEqual(service.events, []);
  assert.ok(!existsSync(journal));
});

test('failed bootout leaves a healthy previous worker loaded', async (t) => {
  const { service, sync, old } = fixture(t);
  service.bootoutFails = true;
  assert.equal(await sync(), 'update_rolled_back');
  assert.deepEqual(service.events, [`stop ${old}`]);
  assert.equal(service.loaded, old);
});

test('rollback checks previous service readiness before clearing recovery state', async (t) => {
  const { service, sync, old, target, journal } = fixture(t);
  service.unavailable.add(target.digest);
  service.broken.add(old);
  assert.equal(await sync(), 'recovery_required');
  assert.ok(existsSync(journal));
  service.broken.clear();
  assert.equal(await sync(), 'update_rolled_back');
  assert.equal(service.loaded, old);
  assert.ok(!existsSync(journal));
  assert.deepEqual(service.events, [
    `stop ${old}`,
    `start ${target.digest}`,
    `stop ${target.digest}`,
    `start ${old}`,
    `start ${old}`,
  ]);
});

test('crashes after bootout and before commit resume without a second service', async (t) => {
  const { service, sync, old, target, journal } = fixture(t);
  const interrupted = JSON.stringify({ previous: old, target, phase: 'switch' });
  writeFileSync(journal, interrupted);
  service.loaded = null;
  assert.equal(await sync(), 'ready');
  writeFileSync(journal, interrupted);
  assert.equal(await sync(), 'ready');
  assert.deepEqual(service.events, [`start ${target.digest}`]);
  assert.ok(!existsSync(journal));
});

test('a malformed recovery record cannot replace an unrelated job', async (t) => {
  const { journal, service, sync, target } = fixture(t);
  writeFileSync(journal, JSON.stringify({ target, previous: '../../foreign', phase: 'restore' }));
  assert.equal(await sync(), 'recovery_required');
  assert.ok(existsSync(journal));
  assert.deepEqual(service.events, []);
});

test('a later update can finish a previous switch before applying its own payload', async (t) => {
  const { service, old, target, sync, journal, record } = fixture(t);
  const pending = { ...target };
  writeFileSync(journal, JSON.stringify({ previous: old, target: pending, phase: 'switch' }));
  target.build++;
  assert.equal(await sync(), 'ready');
  assert.deepEqual(service.events, [`stop ${old}`, `start ${target.digest}`]);
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), target);
  assert.ok(!existsSync(journal));
});

test('a worker that never drains cannot be replaced or started a second time', async (t) => {
  const { service, sync, old, journal } = fixture(t);
  service.tunnelPolls = 1000;
  assert.equal(await sync(), 'recovery_required');
  assert.ok(existsSync(journal));
  assert.deepEqual(
    service.events.filter((event) => event !== 'draining'),
    [`stop ${old}`],
  );
});

test('renewal drains a recognized earlier or current worker and accepts a paused Mac', async (t) => {
  const { service, old, target, configure, pause, record, plist } = fixture(t, 'pause');
  const previous = JSON.stringify({ build: 6, digest: old });
  writeFileSync(record, previous);
  target.build = 7;
  service.tunnelPolls = 1;
  assert.equal(await pause(), 'paused');
  assert.ok(!existsSync(plist));
  assert.equal(readFileSync(record, 'utf8'), previous);
  assert.equal(await pause(), 'paused');
  configure(target.digest);
  service.exited = true;
  writeFileSync(record, JSON.stringify(target));
  assert.equal(await pause(), 'paused');
  assert.deepEqual(service.events, [`stop ${old}`, 'draining', `stop ${target.digest}`]);
  assert.ok(!existsSync(plist));
});

test('renewal resolves an interrupted update only after a verified shutdown', async (t) => {
  const { service, old, target, journal, pause } = fixture(t, 'pause');
  const pending = { previous: old, target, phase: 'restore' };
  writeFileSync(journal, JSON.stringify({ ...pending, previous: null }));
  assert.equal(await pause(), 'recovery_required');
  assert.deepEqual(service.events, []);
  writeFileSync(journal, JSON.stringify(pending));
  service.bootoutFails = true;
  assert.equal(await pause(), 'recovery_required');
  assert.ok(existsSync(journal));
  service.bootoutFails = false;
  assert.equal(await pause(), 'paused');
  assert.equal(service.loaded, null);
  assert.ok(!existsSync(journal));
});

test('renewal refuses invalid journals, unknown or damaged workers and downgrades', async (t) => {
  const { service, old, worker, pause, record, journal, plist } = fixture(t, 'pause');
  writeFileSync(journal, '{}');
  assert.equal(await pause(), 'recovery_required');
  rmSync(journal);
  rmSync(record);
  assert.equal(await pause(), 'worker_unknown');
  for (const build of [9, 8]) {
    writeFileSync(record, JSON.stringify({ build, digest: old }));
    assert.equal(await pause(), 'worker_unknown');
  }
  writeFileSync(record, JSON.stringify({ build: 7, digest: old }));
  writeFileSync(worker(old), 'damaged');
  assert.equal(await pause(), 'worker_unknown');
  assert.ok(existsSync(plist));
  assert.deepEqual(service.events, []);
});

test('an unsuccessful renewal pause preserves the service definition', async (t) => {
  const { service, pause, plist } = fixture(t, 'pause');
  service.bootoutFails = true;
  assert.equal(await pause(), 'recovery_required');
  assert.ok(existsSync(plist));
});
