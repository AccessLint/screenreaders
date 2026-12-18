import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { errorMessage, type VoiceOverCleanup } from './session';
import * as z from 'zod';

const desktopLockName = 'desktop.lock';
const desktopRecordName = 'state.json';
const pidSchema = z.int32().positive();
export const runIdSchema = z.string().regex(/^run-[A-Za-z0-9]+$/);

const desktopRecordSchema = z.object({
  // Older records may have outstanding ownership of VoiceOver. Never reclaim them here.
  version: z.literal(2),
  runId: runIdSchema,
  ownerPid: pidSchema,
  bootId: z.uuid().optional(),
  browser: z.enum(['untouched', 'safari-pending', 'closed']),
  inputPending: z.boolean(),
});

type DesktopRecord = z.infer<typeof desktopRecordSchema>;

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

function cacheDirectory() {
  return path.join(os.homedir(), 'Library', 'Caches', 'com.accesslint.voiceover');
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function processExists(pid: number): boolean {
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

  function recover(updating = false) {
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
        if (updating) {
          throw busy(marker);
        }

        if (!previousBoot({}, marker)) {
          throw new Error('The previous worker did not record its PID.');
        }
      } else {
        const prior = reservationSchema.parse(JSON.parse(contents));
        if (!previousBoot(prior, marker) && processExists(prior.ownerPid)) {
          throw busy(marker);
        }

        if (updating && prior.id !== 'worker-update') {
          throw busy(marker);
        }
      }

      if (updating && fs.lstatSync(path.join(cache, desktopLockName), { throwIfNoEntry: false })) {
        throw busy(marker);
      }

      if (!updating && !recoverIfNeeded(cache) && !safariStopped()) {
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
    recoverAfterReboot() {
      const directory = path.join(cache, desktopLockName);
      try {
        const release = lockGuard(cache);
        try {
          const contents = readMarker();
          const lease =
            contents === undefined ? undefined : reservationSchema.parse(JSON.parse(contents));
          const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
          const record = entry?.isDirectory() ? readDesktopRecord(directory) : undefined;
          if (entry && !record) {
            return 'cleanup_required';
          }
          const current = bootId()?.toLowerCase();
          if (
            current &&
            record?.bootId?.toLowerCase() === current &&
            processExists(record.ownerPid)
          ) {
            return 'test_active';
          }
          for (const owner of [lease, record]) {
            if (!owner) {
              continue;
            }

            if (!current || !owner.bootId) {
              return 'cleanup_required';
            }

            if (owner.bootId.toLowerCase() === current) {
              return processExists(owner.ownerPid) ? 'busy' : 'cleanup_required';
            }
          }

          if (record?.inputPending) {
            return 'cleanup_required';
          }

          if ((record?.browser === 'safari-pending' || (lease && !record)) && !safariStopped()) {
            return 'cleanup_safari';
          }

          if (record) {
            recoverIfNeeded(cache, record.runId);
          }

          if (readMarker() !== contents) {
            return 'busy';
          }

          if (lease) {
            fs.unlinkSync(marker);
          }

          return 'idle';
        } finally {
          release();
        }
      } catch (error) {
        if (hasErrorCode(error, 'VOICEOVER_DESKTOP_BUSY')) {
          return inspectDesktopLock(cache).state === 'active' ? 'test_active' : 'busy';
        }

        return 'cleanup_required';
      }
    },
    acquire(id: string) {
      recover(id === 'worker-update');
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
    idle({ recoverLock = false } = {}) {
      try {
        recover();
        if (recoverLock) {
          const status = inspectDesktopLock(cache);
          if (status.state === 'recoverable' && status.runId) {
            recoverDesktopLock(cache, status.runId);
          }
        }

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

function writeDesktopRecord(directory: string, record: DesktopRecord) {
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
  if (record.browser === 'safari-pending' && (!rebooted || !safariStopped())) {
    return 'The previous Safari WebDriver session did not report verified teardown.';
  }

  if (record.inputPending) {
    return 'The previous VoiceOver input did not report completion.';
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
      detail: 'The lock has no complete cleanup record for this SDK version.',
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

  return { ...info, state: 'recoverable' };
}

export function recoverVoiceOverLock(runId: string) {
  return recoverDesktopLock(cacheDirectory(), runId);
}

export function recoverDesktopLock(cache: string, runId: string) {
  const release = lockGuard(cache);
  try {
    const recovered = recoverIfNeeded(cache, runId);
    if (!recovered) {
      throw new Error(
        'There is no VoiceOver desktop lock to recover. Check voiceover-diagnostics status on the Mac that ran the test.',
      );
    }

    return recovered;
  } finally {
    release();
  }
}

function recoverIfNeeded(cache: string, runId?: string) {
  const directory = path.join(cache, desktopLockName);
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) {
    return;
  }

  try {
    const record = entry.isDirectory() ? readDesktopRecord(directory) : undefined;
    if (!record) {
      throw new Error('The lock has no complete cleanup record for this SDK version.');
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
      version: 2,
      runId: path.basename(directory),
      ownerPid: process.pid,
      bootId: bootId(),
      browser: 'untouched',
      inputPending: false,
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
  function persist(change: Partial<typeof record>) {
    const updated = { ...record, ...change };
    writeDesktopRecord(lock, updated);
    record = updated;
  }

  function finish(reason: string, keepDiagnostics = false): VoiceOverCleanup {
    const browser =
      record.browser === 'safari-pending'
        ? 'unverified'
        : record.browser === 'untouched'
          ? 'not-launched'
          : record.browser;
    const voiceover = record.inputPending ? 'unverified' : 'unchanged';
    const verified = browser !== 'unverified' && !record.inputPending;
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
    recordInputPending: () => persist({ inputPending: true }),
    recordInputComplete: () => persist({ inputPending: false }),
    recordSafariStarting: () => persist({ browser: 'safari-pending' }),
    recordSafariClosed: () => persist({ browser: 'closed' }),
    finish,
  };
}
