import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/v4';

const legacy = new Set([
  '7b5fffd7698161224bc1ad453513051018e732a0cd7f6459463b57faa839100e',
  'a18cc9ece6bdcd88fc6838e03088c6d9a83601a8a0b4938f23c3d071e0832de1',
  '708bd37e66a2b5d1183eb0e19150f0328d6f1a8b3a35393ff6461c64343dce4e',
]);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const release = z.strictObject({ digest, build: z.int().positive() });
const update = z.strictObject({
  target: release,
  previous: digest.nullable(),
  phase: z.enum(['switch', 'restore']),
});
type Release = z.infer<typeof release>;
type Result =
  | 'ready'
  | 'paused'
  | 'worker_unknown'
  | 'update_failed'
  | 'update_rolled_back'
  | 'recovery_required';

function command(file: string, args: string[], input?: string, cwd?: string) {
  const result = spawnSync(file, args, { encoding: 'utf8', input, cwd, timeout: 15_000 });
  if (
    (file === '/bin/launchctl' && args[0] === 'print' && result.status === 113) ||
    (file === '/usr/sbin/lsof' && result.status === 1)
  ) {
    return '';
  }

  if (result.status !== 0) {
    throw new Error('Could not manage the hosted LaunchAgent.');
  }

  return result.stdout;
}

function fileExists(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) {
    return false;
  }

  if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o022) {
    throw new Error('Unsafe worker file.');
  }

  return true;
}

function replace(path: string, value: string) {
  const temp = join(dirname(path), `.worker-${randomUUID()}`);
  try {
    writeFileSync(temp, value, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function launchAgent(
  directory: string,
  resume: boolean,
  run: typeof command,
  pause: () => Promise<void>,
) {
  const library = dirname(dirname(dirname(directory)));
  const workers = join(directory, 'workers');
  const agents = join(library, 'LaunchAgents');
  const label = 'com.accesslint.voiceover.hosted';
  const plist = join(agents, `${label}.plist`);
  const domain = `gui/${process.getuid?.()}`;
  const service = `${domain}/${label}`;
  const log = join(library, 'Logs/AccessLint/screen-reader-lab-hosted.log');
  if (resume) {
    for (const path of [agents, dirname(log)]) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
    }
  }
  for (const path of [directory, agents, workers, dirname(log)]) {
    if (realpathSync(path) !== path) {
      throw new Error('Refusing to update a linked service directory.');
    }
  }
  if (fileExists(join(agents, 'homebrew.mxcl.voiceover-mcp.plist'))) {
    throw new Error('Unrecognized hosted service.');
  }
  fileExists(log);

  function definition(id: string) {
    return {
      Label: label,
      ProgramArguments: [join(workers, id, 'guest/voiceover-worker'), 'serve'],
      LimitLoadToSessionType: 'Aqua',
      RunAtLoad: true,
      KeepAlive: { SuccessfulExit: false },
      ExitTimeOut: 60,
      StandardOutPath: log,
      StandardErrorPath: log,
    };
  }

  function loaded() {
    const output = run('/bin/launchctl', ['print', service]);
    if (!output) {
      return;
    }
    const program = output.match(/^\s*program = (.+)$/m)?.[1];
    const pid = output.match(/^\s*pid = (\d+)$/m)?.[1];

    return { program, pid };
  }

  function inspect() {
    const job = loaded();
    if (!fileExists(plist)) {
      if (job) {
        throw new Error('Missing service definition.');
      }

      return { current: null, job };
    }
    const current = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]));
    const program = current.ProgramArguments?.[0];
    const id = digest.parse(program?.split('/').at(-3));
    if (!isDeepStrictEqual(current, definition(id)) || (job && job.program !== program)) {
      throw new Error('Unexpected LaunchAgent definition.');
    }

    return { current: id, job };
  }

  function verify(id: string) {
    const root = join(workers, id);
    const manifest = join(root, 'payload.sha256');
    const executable = join(root, 'guest/voiceover-worker');
    if (
      !fileExists(executable) ||
      realpathSync(executable) !== executable ||
      !(lstatSync(executable).mode & 0o100) ||
      !fileExists(manifest) ||
      createHash('sha256').update(readFileSync(manifest)).digest('hex') !== id
    ) {
      throw new Error('Unexpected worker payload.');
    }
    run('/usr/bin/shasum', ['-a', '256', '--status', '-c', 'payload.sha256'], undefined, root);
  }

  function drained() {
    const processes = run('/bin/ps', ['-ww', '-U', String(process.getuid?.()), '-o', 'pid=,comm=']);

    return !processes.split('\n').some((line) => {
      const match = line.match(/^\s*(\d+)\s+(.+)$/);
      const path = match?.[2];

      return (
        match?.[1] !== String(process.pid) &&
        path?.startsWith(`${workers}/`) &&
        (path.endsWith('/runtime/bun') || path.endsWith('/guest/bin/cloudflared'))
      );
    });
  }

  async function waitUntil(check: () => boolean) {
    for (let count = 0; count < 130; count++) {
      if (check()) {
        return;
      }
      await pause();
    }
    throw new Error('Timed out waiting for the hosted worker.');
  }

  async function activate(desired: string | null, alternate: string | null) {
    if (desired) {
      verify(desired);
    }
    const { current, job } = inspect();
    if (current !== desired && current !== alternate) {
      throw new Error('The hosted service changed.');
    }

    if (current !== desired && job) {
      run('/bin/launchctl', ['bootout', service]);
    }

    if (current === desired && desired && job && !job.pid) {
      await pause();
      const retry = inspect();
      if (retry.current === desired && retry.job && !retry.job.pid && drained()) {
        run('/bin/launchctl', ['kickstart', service]);
      }
    }

    if (current !== desired || !job) {
      await waitUntil(() => !loaded() && drained());
      const stopped = inspect();
      if (stopped.current !== current || stopped.job) {
        throw new Error('The service changed during shutdown.');
      }

      if (!desired) {
        if (current) {
          unlinkSync(plist);
        }

        return;
      }
      const json = JSON.stringify(definition(desired));
      replace(plist, run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '-'], json));
      run('/bin/launchctl', ['bootstrap', domain, plist]);
    }

    let previousPid: string | undefined;
    await waitUntil(() => {
      const job = loaded();
      const pid = job?.pid;
      const listening =
        pid &&
        desired &&
        job.program === definition(desired).ProgramArguments[0] &&
        run('/usr/sbin/lsof', [
          '-nP',
          '-a',
          '-p',
          pid,
          '-iTCP@127.0.0.1:18443',
          '-sTCP:LISTEN',
          '-t',
        ]).trim() === pid;
      const stable = !!listening && previousPid === pid;
      previousPid = listening ? pid : undefined;

      return stable;
    });
  }

  return { inspect, verify, activate };
}

function canUpgrade(from: Release, to: Release) {
  return from.build < to.build || (from.build === to.build && from.digest === to.digest);
}

function knownWorker(current: string, last: Release | null) {
  return last ? current === last.digest : legacy.has(current);
}

export async function pauseWorker(
  input: Release & { directory: string },
  run = command,
  pause = () => delay(500),
) {
  const { directory } = input;
  let failure: 'worker_unknown' | 'recovery_required' = 'worker_unknown';
  try {
    const journal = join(directory, 'worker-update.json');
    const interrupted = fileExists(journal);
    if (interrupted) {
      failure = 'recovery_required';
    }
    const record = join(directory, 'worker-build.json');
    const last = fileExists(record)
      ? release.parse(JSON.parse(readFileSync(record, 'utf8')))
      : null;
    const target = release.parse({ digest: input.digest, build: input.build });
    if (last && !canUpgrade(last, target)) {
      return 'worker_unknown';
    }
    const agent = launchAgent(directory, true, run, pause);
    const { current } = agent.inspect();
    if (interrupted) {
      const pending = update.parse(JSON.parse(readFileSync(journal, 'utf8')));
      if (
        !canUpgrade(pending.target, target) ||
        (last && !canUpgrade(last, pending.target)) ||
        (current && current !== pending.target.digest && current !== pending.previous)
      ) {
        return 'recovery_required';
      }
    }
    agent.verify(target.digest);
    if (current && current !== target.digest) {
      if (!knownWorker(current, last)) {
        return 'worker_unknown';
      }
      agent.verify(current);
    }
    failure = 'recovery_required';
    await agent.activate(null, current);
    if (interrupted) {
      unlinkSync(journal);
    }

    return 'paused';
  } catch {
    return failure;
  }
}

export async function switchWorker(
  input: Release & { directory: string; resume: boolean },
  run = command,
  pause = () => delay(500),
): Promise<Result> {
  const { directory, resume } = input;
  const journal = join(directory, 'worker-update.json');
  const record = join(directory, 'worker-build.json');
  let failure: Result = 'worker_unknown';
  try {
    if (fileExists(journal)) {
      failure = 'recovery_required';
    }
    const agent = launchAgent(directory, resume, run, pause);
    const target = release.parse({ digest: input.digest, build: input.build });
    let last = fileExists(record) ? release.parse(JSON.parse(readFileSync(record, 'utf8'))) : null;
    let pending = fileExists(journal)
      ? update.parse(JSON.parse(readFileSync(journal, 'utf8')))
      : null;
    for (;;) {
      const { current } = agent.inspect();
      const next = pending?.target ?? target;
      if (!canUpgrade(next, target) || (last && !canUpgrade(last, next))) {
        return 'worker_unknown';
      }

      const committed = isDeepStrictEqual(last, next);
      if (current === next.digest && (!pending || (committed && pending.phase === 'switch'))) {
        failure = 'recovery_required';
        await agent.activate(next.digest, next.digest);
      } else {
        if (!pending) {
          if (!current && !resume) {
            return 'paused';
          }

          if (current && !knownWorker(current, last)) {
            return 'worker_unknown';
          }
          failure = 'update_failed';
          if (current) {
            agent.verify(current);
          }
          pending = { target, previous: current, phase: 'switch' };
          replace(journal, JSON.stringify(pending));
        }
        failure = 'recovery_required';
        const { previous } = pending;
        if (previous && previous !== last?.digest && !legacy.has(previous)) {
          return failure;
        }

        if (pending.phase === 'switch') {
          try {
            await agent.activate(next.digest, previous);
          } catch {
            pending.phase = 'restore';
            replace(journal, JSON.stringify(pending));
          }
        }

        if (pending.phase === 'restore') {
          await agent.activate(previous, next.digest);
          unlinkSync(journal);

          return previous ? 'update_rolled_back' : 'update_failed';
        }
      }

      if (!committed) {
        replace(record, JSON.stringify(next));
      }

      if (pending) {
        unlinkSync(journal);
      }

      if (next.digest === target.digest && next.build === target.build) {
        return 'ready';
      }
      last = next;
      pending = null;
    }
  } catch {
    return failure;
  }
}
