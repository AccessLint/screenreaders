import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

type VoiceOverState =
  | { state: 'untouched' | 'restored' }
  | { state: 'pending' | 'settled'; initiallyEnabled: boolean; session?: number };

export interface DesktopRecord {
  version: 1;
  runId: string;
  ownerPid: number;
  xcodebuild: 'starting' | number | null;
  runnerPid?: number;
  browser: 'untouched' | 'playwright-owned' | 'pending' | 'closed' | number;
  voiceover: VoiceOverState;
}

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

interface DesktopSnapshot {
  session: number;
  voiceOverEnabled: boolean;
  voiceOverRunning: boolean;
}

const runIdPattern = /^run-[A-Za-z0-9]+$/;

export function cacheDirectory() {
  return path.join(os.homedir(), 'Library', 'Caches', 'com.accesslint.voiceover');
}

export function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

export function isPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0x7fff_ffff;
}

export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !hasErrorCode(error, 'ESRCH');
  }
}

function busy(directory: string): Error {
  return Object.assign(
    new Error(`The VoiceOver desktop is locked at ${directory}. Run voiceover lock status.`),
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
    if (!fs.fstatSync(fd).isFile()) throw new Error('The VoiceOver desktop guard is not a file.');
    const locked = spawnSync('/usr/bin/lockf', ['-s', '-t', '0', '3'], {
      stdio: ['ignore', 'ignore', 'pipe', fd],
      timeout: 5_000,
    });
    if (locked.status === 75) throw busy(path.join(cache, 'desktop.lock'));
    if (locked.status !== 0) {
      throw new Error('Could not acquire the VoiceOver desktop guard.', { cause: locked.error });
    }
    return () => fs.closeSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

export function acquireDesktopLock(cache = cacheDirectory()): DesktopLease {
  const release = lockGuard(cache);
  const directory = path.join(cache, 'desktop.lock');

  try {
    fs.mkdirSync(directory, { mode: 0o700 });
    return { directory, release };
  } catch (error) {
    release();
    if (hasErrorCode(error, 'EEXIST')) throw busy(directory);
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
    fs.renameSync(temporary, path.join(directory, 'state.json'));
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function readDesktopRecord(directory: string): DesktopRecord | undefined {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'));
    const voiceover = record?.voiceover;
    if (
      record?.version === 1 &&
      typeof record.runId === 'string' &&
      runIdPattern.test(record.runId) &&
      isPid(record.ownerPid) &&
      (record.xcodebuild === null ||
        record.xcodebuild === 'starting' ||
        isPid(record.xcodebuild)) &&
      (record.runnerPid === undefined || isPid(record.runnerPid)) &&
      (['untouched', 'playwright-owned', 'pending', 'closed'].includes(record.browser) ||
        isPid(record.browser)) &&
      (voiceover?.state === 'untouched' ||
        voiceover?.state === 'restored' ||
        ((voiceover?.state === 'pending' || voiceover?.state === 'settled') &&
          typeof voiceover.initiallyEnabled === 'boolean' &&
          (voiceover.session === undefined || Number.isSafeInteger(voiceover.session))))
    ) {
      return record;
    }
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT') && !(error instanceof SyntaxError)) throw error;
  }
}

function readLegacyRecord(directory: string, cache: string) {
  const read = (name: string) => {
    try {
      return fs.readFileSync(path.join(directory, name), 'utf8').trim();
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) throw error;
    }
  };
  const pid = Number(read('pid'));
  const session = read('session');
  const runId = session && path.basename(session);
  return {
    ownerPid: isPid(pid) ? pid : undefined,
    ...(runId && runIdPattern.test(runId) && { runId, diagnostics: path.join(cache, runId) }),
  };
}

function cleanupIssue(record: DesktopRecord): string | undefined {
  if (record.xcodebuild === 'starting')
    return 'XCTest startup was interrupted before its PID was recorded.';
  if (
    (record.xcodebuild !== null && processExists(record.xcodebuild)) ||
    (record.runnerPid !== undefined && processExists(record.runnerPid))
  ) {
    return 'The previous XCTest processes have not been verified as exited.';
  }
  if (record.browser === 'pending') return 'The previous WebKit launch did not report an outcome.';
  if (typeof record.browser === 'number' && processExists(record.browser)) {
    return `The WebKit process from the previous run (PID ${record.browser}) has not been verified as exited.`;
  }
  if (record.voiceover.state === 'pending')
    return 'The previous VoiceOver startup did not report an outcome.';
  if (record.voiceover.state === 'settled' && record.voiceover.session === undefined) {
    return 'The previous VoiceOver graphical session could not be identified.';
  }
}

export function getVoiceOverLockStatus(): VoiceOverLockStatus {
  return inspectDesktopLock(cacheDirectory());
}

export function inspectDesktopLock(cache: string): VoiceOverLockStatus {
  const directory = path.join(cache, 'desktop.lock');
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) return { state: 'free' };
  if (!entry.isDirectory()) {
    return { state: 'cleanup-unverified', detail: 'The lock path is not a desktop run directory.' };
  }

  const record = readDesktopRecord(directory);
  if (!record) {
    const legacy = readLegacyRecord(directory, cache);
    if (legacy.ownerPid && processExists(legacy.ownerPid)) return { ...legacy, state: 'active' };

    return {
      ...legacy,
      state: 'cleanup-unverified',
      detail: 'The lock has no complete cleanup record.',
    };
  }

  const info = {
    runId: record.runId,
    ownerPid: record.ownerPid,
    diagnostics: path.join(cache, record.runId),
  };
  if (processExists(record.ownerPid)) return { ...info, state: 'active' };

  const detail = cleanupIssue(record);
  if (detail) return { ...info, state: 'cleanup-unverified', detail };
  if (record.voiceover.state === 'settled') {
    return {
      ...info,
      state: 'cleanup-unverified',
      detail: `Run voiceover lock recover ${record.runId} to verify the current VoiceOver state.`,
    };
  }
  return { ...info, state: 'recoverable' };
}

function readDesktopSnapshot(): DesktopSnapshot {
  const result = execFileSync(
    '/usr/bin/xcrun',
    ['swift', path.join(__dirname, '..', 'native', 'CheckDesktop.swift')],
    {
      encoding: 'utf8',
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const snapshot = JSON.parse(result);
  if (
    !Number.isSafeInteger(snapshot?.session) ||
    typeof snapshot.voiceOverEnabled !== 'boolean' ||
    typeof snapshot.voiceOverRunning !== 'boolean'
  ) {
    throw new Error('Could not verify the current VoiceOver desktop state.');
  }
  return snapshot;
}

export function recoverVoiceOverLock(runId: string) {
  return recoverDesktopLock(cacheDirectory(), runId);
}

export function recoverDesktopLock(
  cache: string,
  runId: string,
  snapshot = readDesktopSnapshot,
): { state: 'recovered'; runId: string; archive: string } {
  const directory = path.join(cache, 'desktop.lock');
  const release = lockGuard(cache);

  try {
    const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!entry) throw new Error('There is no VoiceOver desktop lock to recover.');
    const record = entry.isDirectory() ? readDesktopRecord(directory) : undefined;
    if (!record)
      throw new Error(
        'Desktop cleanup is unverified because the lock has no complete cleanup record.',
      );
    if (record.runId !== runId) {
      throw new Error(
        `The VoiceOver desktop lock belongs to ${record.runId}. Run voiceover lock status.`,
      );
    }
    if (processExists(record.ownerPid)) throw busy(directory);

    const issue = cleanupIssue(record);
    if (issue) throw new Error(issue);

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
    fs.renameSync(directory, archive);
    return { state: 'recovered', runId, archive };
  } finally {
    release();
  }
}
