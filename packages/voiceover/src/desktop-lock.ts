import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { errorMessage, type VoiceOverCleanup } from './session';
import * as z from 'zod';

import type { RunnerMessage } from './runner-protocol';

const desktopLockName = 'desktop.lock';
const desktopRecordName = 'state.json';
const pidSchema = z.int32().positive();

const voiceOverStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.enum(['untouched', 'restored', 'move-pending']) }),
  z.object({
    state: z.enum(['pending', 'settled']),
    initiallyEnabled: z.boolean(),
    session: z.int().optional(),
  }),
]);
const desktopRecordSchema = z.object({
  version: z.literal(1),
  runId: z.string().regex(/^run-[A-Za-z0-9]+$/),
  ownerPid: pidSchema,
  bootId: z.uuid().optional(),
  xcodebuild: z.union([z.literal('starting'), pidSchema]).nullable(),
  runnerPid: pidSchema.optional(),
  browser: z.enum(['untouched', 'safari-pending', 'closed']),
  voiceover: voiceOverStateSchema,
});
const desktopSnapshotSchema = z.object({
  session: z.int(),
  voiceOverEnabled: z.boolean(),
  voiceOverRunning: z.boolean(),
});

export type DesktopRecord = z.infer<typeof desktopRecordSchema>;
type DesktopSnapshot = z.infer<typeof desktopSnapshotSchema>;

export interface DesktopLease {
  directory: string;
  release(): void;
}

export interface VoiceOverLockStatus {
  state: 'free' | 'active' | 'recoverable' | 'cleanup-unverified';
  runId?: string;
  ownerPid?: number;
  diagnostics?: string;
  detail?: string;
}

export function cacheDirectory() {
  return path.join(os.homedir(), 'Library', 'Caches', 'com.accesslint.voiceover');
}

export function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return !hasErrorCode(error, 'ESRCH');
  }
}

function bootId() {
  if (process.platform !== 'darwin') {
    return;
  }
  const result = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], {
    encoding: 'utf8',
    timeout: 5000,
  });

  return result.status === 0 ? z.uuid().safeParse(result.stdout.trim()).data : undefined;
}

function previousBoot(owner: { bootId?: string }, ...paths: string[]) {
  if (owner.bootId) {
    const current = bootId();

    return current !== undefined && current.toLowerCase() !== owner.bootId.toLowerCase();
  }

  const boot = Date.now() - (os.uptime() + 1) * 1000;

  return paths.every((file) => {
    const stat = fs.lstatSync(file);

    return stat.birthtimeMs > 0 && Math.max(stat.birthtimeMs, stat.ctimeMs, stat.mtimeMs) < boot;
  });
}

function safariStopped() {
  const result = spawnSync('/bin/ps', ['-axww', '-o', 'comm='], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (result.status !== 0 || !result.stdout.trim()) {
    return false;
  }

  return !result.stdout
    .split('\n')
    .some((command) =>
      /^(Safari|safaridriver|com\.apple\.WebDriver\.HTTPService)$/.test(
        path.basename(command.trim()),
      ),
    );
}

function busy(directory: string): Error {
  return Object.assign(
    new Error(
      `The VoiceOver desktop is locked at ${directory}. Inspect it with voiceover-diagnostics status.`,
    ),
    { code: 'VOICEOVER_DESKTOP_BUSY' },
  );
}

function lockGuard(cache: string): () => void {
  fs.mkdirSync(cache, { mode: 0o700, recursive: true });
  const fd = fs.openSync(
    path.join(cache, 'desktop.guard'),
    fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,
    0o600,
  );

  try {
    if (!fs.fstatSync(fd).isFile()) {
      throw new Error('The VoiceOver desktop guard is not a file.');
    }
    const locked = spawnSync('/usr/bin/lockf', ['-s', '-t', '0', '3'], {
      stdio: ['ignore', 'ignore', 'pipe', fd],
      timeout: 5_000,
    });
    if (locked.status === 75) {
      throw busy(path.join(cache, desktopLockName));
    }

    if (locked.status !== 0) {
      throw new Error('Could not acquire the VoiceOver desktop guard.', { cause: locked.error });
    }

    return () => fs.closeSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

const reservationSchema = z.strictObject({
  id: z.string().min(1),
  ownerPid: pidSchema,
  bootId: z.uuid().optional(),
});

export function createVoiceOverReservation(stateDirectory: string) {
  fs.mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const state = fs.lstatSync(stateDirectory);
  if (!state.isDirectory() || state.uid !== process.getuid?.() || state.mode & 0o077) {
    throw new Error(
      'The desktop reservation directory must be private and owned by its service user.',
    );
  }

  const marker = path.join(stateDirectory, 'desktop.lease');
  const cache = cacheDirectory();
  const owner = { ownerPid: process.pid, bootId: bootId() };
  let held: string | undefined;

  function readMarker() {
    const entry = fs.lstatSync(marker, { throwIfNoEntry: false });
    if (!entry) {
      return;
    }

    if (!entry.isFile() || entry.uid !== process.getuid?.() || entry.size > 1024) {
      throw new Error('Invalid VoiceOver desktop reservation.');
    }

    return fs.readFileSync(marker, 'utf8').trim();
  }

  function recover() {
    if (!fs.lstatSync(marker, { throwIfNoEntry: false })) {
      return;
    }

    const release = lockGuard(cache);
    try {
      const contents = readMarker();
      if (contents === undefined) {
        return;
      }

      if (contents === held) {
        throw new Error('The previous desktop reservation did not report verified cleanup.');
      }

      if (z.uuid().safeParse(contents).success) {
        if (!previousBoot({}, marker)) {
          throw new Error('The previous worker did not record its PID.');
        }
      } else {
        const prior = reservationSchema.parse(JSON.parse(contents));
        if (!previousBoot(prior, marker) && processExists(prior.ownerPid)) {
          throw busy(marker);
        }
      }

      if (!recoverIfNeeded(cache) && !safariStopped()) {
        throw new Error('Cannot verify Safari cleanup without a desktop journal.');
      }

      if (readMarker() === contents) {
        fs.unlinkSync(marker);
      }
    } finally {
      release();
    }
  }

  return {
    acquire(id: string) {
      recover();
      const contents = JSON.stringify({ id, ...owner });
      try {
        fs.writeFileSync(marker, contents, { flag: 'wx', mode: 0o600, flush: true });
      } catch (error) {
        if (hasErrorCode(error, 'EEXIST')) {
          throw busy(marker);
        }
        throw error;
      }
      held = contents;
    },
    release() {
      if (!held || readMarker() !== held) {
        throw new Error('The VoiceOver desktop reservation changed.');
      }
      fs.unlinkSync(marker);
      held = undefined;
    },
    idle() {
      try {
        recover();

        return (
          !fs.lstatSync(marker, { throwIfNoEntry: false }) &&
          !fs.lstatSync(path.join(cache, desktopLockName), { throwIfNoEntry: false })
        );
      } catch {
        return false;
      }
    },
  };
}

export function acquireDesktopLock(cache = cacheDirectory()): DesktopLease {
  const release = lockGuard(cache);
  const directory = path.join(cache, desktopLockName);

  try {
    recoverIfNeeded(cache);
    fs.mkdirSync(directory, { mode: 0o700 });

    return { directory, release };
  } catch (error) {
    release();
    if (hasErrorCode(error, 'EEXIST')) {
      throw busy(directory);
    }
    throw error;
  }
}

export function writeDesktopRecord(directory: string, record: DesktopRecord) {
  const temporary = path.join(directory, 'state.tmp');
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(record));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, path.join(directory, desktopRecordName));
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function readDesktopRecord(directory: string): DesktopRecord | undefined {
  try {
    const file = path.join(directory, desktopRecordName);
    if (!fs.lstatSync(file).isFile()) {
      return;
    }
    const json = fs.readFileSync(file, 'utf8');
    const value: unknown = JSON.parse(json);
    const record = desktopRecordSchema.safeParse(value);

    return record.success ? record.data : undefined;
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT') && !(error instanceof SyntaxError)) {
      throw error;
    }
  }
}

function cleanupIssue(record: DesktopRecord, rebooted: boolean): string | undefined {
  if (record.xcodebuild === 'starting') {
    return 'XCTest startup was interrupted before its PID was recorded.';
  }

  if (
    !rebooted &&
    ((record.xcodebuild !== null && processExists(record.xcodebuild)) ||
      (record.runnerPid !== undefined && processExists(record.runnerPid)))
  ) {
    return 'The previous XCTest processes have not been verified as exited.';
  }

  if (record.browser === 'safari-pending' && (!rebooted || !safariStopped())) {
    return 'The previous Safari WebDriver session did not report verified teardown.';
  }

  if (record.voiceover.state === 'move-pending') {
    return 'The previous VoiceOver input did not report completion.';
  }

  if (record.voiceover.state === 'pending') {
    return 'The previous VoiceOver startup did not report an outcome.';
  }

  if (record.voiceover.state === 'settled' && rebooted) {
    return 'The previous VoiceOver graphical session ended before restoration was verified.';
  }

  if (record.voiceover.state === 'settled' && record.voiceover.session === undefined) {
    return 'The previous VoiceOver graphical session could not be identified.';
  }
}

export function getVoiceOverLockStatus(): VoiceOverLockStatus {
  return inspectDesktopLock(cacheDirectory());
}

export function inspectDesktopLock(cache: string): VoiceOverLockStatus {
  const directory = path.join(cache, desktopLockName);
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) {
    return { state: 'free' };
  }

  if (!entry.isDirectory()) {
    return { state: 'cleanup-unverified', detail: 'The lock path is not a desktop run directory.' };
  }

  const record = readDesktopRecord(directory);
  if (!record) {
    return {
      state: 'cleanup-unverified',
      detail: 'The lock has no complete cleanup record.',
    };
  }

  const info = {
    runId: record.runId,
    ownerPid: record.ownerPid,
    diagnostics: path.join(cache, record.runId),
  };
  const rebooted = previousBoot(record, directory, path.join(directory, desktopRecordName));
  if (!rebooted && processExists(record.ownerPid)) {
    return { ...info, state: 'active' };
  }

  const detail = cleanupIssue(record, rebooted);
  if (detail) {
    return { ...info, state: 'cleanup-unverified', detail };
  }

  if (record.voiceover.state === 'settled') {
    return {
      ...info,
      state: 'cleanup-unverified',
      detail:
        'Run voiceover-diagnostics recover with this run ID to verify the current VoiceOver state.',
    };
  }

  return { ...info, state: 'recoverable' };
}

function readDesktopSnapshot(): DesktopSnapshot {
  const stdout = execFileSync(
    '/usr/bin/xcrun',
    ['swift', path.join(__dirname, '..', 'native', 'CheckDesktop.swift')],
    {
      encoding: 'utf8',
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const value: unknown = JSON.parse(stdout);
  const snapshot = desktopSnapshotSchema.safeParse(value);
  if (!snapshot.success) {
    throw new Error('Could not verify the current VoiceOver desktop state.');
  }

  return snapshot.data;
}

export function recoverVoiceOverLock(runId: string) {
  return recoverDesktopLock(cacheDirectory(), runId);
}

export function recoverDesktopLock(cache: string, runId: string, snapshot = readDesktopSnapshot) {
  const release = lockGuard(cache);
  try {
    const recovered = recoverIfNeeded(cache, runId, snapshot);
    if (!recovered) {
      throw new Error('There is no VoiceOver desktop lock to recover.');
    }

    return recovered;
  } finally {
    release();
  }
}

function recoverIfNeeded(cache: string, runId?: string, snapshot = readDesktopSnapshot) {
  const directory = path.join(cache, desktopLockName);
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) {
    return;
  }

  try {
    const record = entry.isDirectory() ? readDesktopRecord(directory) : undefined;
    if (!record) {
      throw new Error('The lock has no complete cleanup record.');
    }

    if (runId !== undefined && record.runId !== runId) {
      throw new Error(
        `The VoiceOver desktop lock belongs to ${record.runId}. Inspect it with voiceover-diagnostics status.`,
      );
    }

    const rebooted = previousBoot(record, directory, path.join(directory, desktopRecordName));
    if (!rebooted && processExists(record.ownerPid)) {
      throw busy(directory);
    }

    const issue = cleanupIssue(record, rebooted);
    if (issue) {
      throw new Error(issue);
    }

    if (record.voiceover.state === 'settled') {
      const desktop = snapshot();
      if (desktop.session !== record.voiceover.session) {
        throw new Error('Run recovery in the graphical session that started VoiceOver.');
      }

      if (
        desktop.voiceOverEnabled !== record.voiceover.initiallyEnabled ||
        desktop.voiceOverRunning !== record.voiceover.initiallyEnabled
      ) {
        throw new Error('macOS VoiceOver has not returned to its initial enabled state.');
      }
    }

    const archive = path.join(cache, `recovered-desktop-lock-${record.runId}`);
    if (fs.lstatSync(archive, { throwIfNoEntry: false })) {
      throw new Error('The archive for this desktop run already exists.');
    }
    fs.renameSync(directory, archive);

    return { state: 'recovered' as const, runId: record.runId, archive };
  } catch (cause) {
    if (hasErrorCode(cause, 'VOICEOVER_DESKTOP_BUSY')) {
      throw cause;
    }
    throw Object.assign(
      new Error(`Desktop cleanup is unverified. ${errorMessage(cause)}`, { cause }),
      {
        code: 'VOICEOVER_CLEANUP_REQUIRED',
      },
    );
  }
}

export function createDesktopJournal(lease: DesktopLease) {
  const lock = lease.directory;
  let directory: string | undefined;
  let record: DesktopRecord;

  try {
    directory = fs.mkdtempSync(path.join(fs.realpathSync(path.dirname(lock)), 'run-'));
    record = {
      version: 1,
      runId: path.basename(directory),
      ownerPid: process.pid,
      bootId: bootId(),
      xcodebuild: null,
      browser: 'untouched',
      voiceover: { state: 'untouched' },
    };
    writeDesktopRecord(lock, record);
  } catch (error) {
    try {
      if (directory) {
        fs.rmSync(directory, { recursive: true, force: true });
      }
      fs.rmSync(lock, { recursive: true, force: true });
    } finally {
      lease.release();
    }
    throw error;
  }

  const session = directory;
  const file = (name: string) => path.join(session, name);
  function persist(change: Partial<typeof record>) {
    const updated = { ...record, ...change };
    writeDesktopRecord(lock, updated);
    record = updated;
  }

  // Returning from receive allows the transport to acknowledge the runner.
  function recordEvent(message: Extract<RunnerMessage, { kind: 'event' }>) {
    switch (message.event) {
      case 'runner-started':
        persist({ runnerPid: message.pid });
        break;
      case 'voiceover-owned':
        persist({
          voiceover: {
            state: 'pending',
            initiallyEnabled: message.initiallyEnabled,
            session: message.session,
          },
        });
        break;
      case 'voiceover-settled':
        if (record.voiceover.state !== 'pending') {
          throw new Error('Missing VoiceOver ownership.');
        }
        persist({ voiceover: { ...record.voiceover, state: 'settled' } });
        break;
      case 'restored':
        persist({ voiceover: { state: 'restored' } });
        break;
    }
  }

  function finish(reason: string, keepDiagnostics = false): VoiceOverCleanup {
    const browser =
      record.browser === 'safari-pending'
        ? 'unverified'
        : record.browser === 'untouched'
          ? 'not-launched'
          : record.browser;
    const voiceover =
      record.voiceover.state === 'restored'
        ? 'restored'
        : record.voiceover.state === 'untouched'
          ? 'unchanged'
          : 'unverified';
    const verified =
      record.xcodebuild === null && browser !== 'unverified' && voiceover !== 'unverified';
    const receipt: VoiceOverCleanup = {
      status: verified ? 'verified' : 'unverified',
      browser,
      voiceover,
      reason,
    };

    try {
      if (verified) {
        fs.renameSync(lock, path.join(session, 'desktop-lock'));
      }
    } catch (error) {
      receipt.status = 'unverified';
      receipt.reason += '\nCould not finalize the desktop lease: ' + errorMessage(error);
    } finally {
      lease.release();
    }

    if (receipt.status === 'unverified' || keepDiagnostics) {
      receipt.diagnostics = session;
    } else {
      try {
        fs.rmSync(session, { recursive: true, force: true });
      } catch (error) {
        receipt.reason += '\nCould not remove run diagnostics: ' + errorMessage(error);
        receipt.diagnostics = session;
      }
    }

    return receipt;
  }

  return {
    file,
    recordXCTest: (xcodebuild: DesktopRecord['xcodebuild']) => persist({ xcodebuild }),
    recordInputPending: () => persist({ voiceover: { state: 'move-pending' } }),
    recordInputComplete: () => persist({ voiceover: { state: 'untouched' } }),
    recordSafariStarting: () => persist({ browser: 'safari-pending' }),
    recordSafariClosed: () => persist({ browser: 'closed' }),
    recordEvent,
    finish,
  };
}
