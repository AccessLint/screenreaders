import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const xcodebuild = '/usr/bin/xcodebuild';

export interface CaptureVoiceOverOptions {
  signal?: AbortSignal;
}

export interface VoiceOverTranscript {
  url: string;
  utterances: string[];
  voiceOverRestored: true;
}

interface Report {
  utterances: string[];
  restored: boolean;
  attemptedEnable: boolean;
}

export function parseURL(value: string | URL): string {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    // The same error covers invalid URLs and unsupported protocols.
  }
  throw new Error('Provide an absolute HTTP or HTTPS URL without embedded credentials.');
}

function checkPlatform() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('VoiceOver requires an Apple silicon Mac.');
  }
  const macOS = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' });
  if (parseInt(macOS, 10) < 27) throw new Error('VoiceOver requires macOS 27 or later.');

  let version;
  try {
    version = execFileSync(xcodebuild, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    throw new Error('Select a full Xcode installation with xcode-select or DEVELOPER_DIR.');
  }
  if (!(Number(version.match(/^Xcode (\d+)/m)?.[1]) >= 27)) {
    throw new Error('VoiceOver requires Xcode 27 or later.');
  }
}

function readReport(session: string, token: string) {
  const log = path.join(session, 'xcodebuild.log');
  const contents = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return parseReport(contents, token);
}

export function parseReport(contents: string, token: string): Report {
  const report: Report = { utterances: [], restored: false, attemptedEnable: false };
  const prefix = 'ACCESSLINT_VOICEOVER ' + token + ' ';
  for (const line of contents.split(/\r?\n/)) {
    if (!line.startsWith(prefix)) continue;
    const event = line.slice(prefix.length);
    if (event === 'enable-attempted') report.attemptedEnable = true;
    if (event === 'restored') report.restored = true;
    if (event.startsWith('utterance ')) {
      const utterance: unknown = JSON.parse(event.slice('utterance '.length));
      if (typeof utterance === 'string') report.utterances.push(utterance);
    }
  }
  return report;
}

async function runXCTest(session: string, url: string, token: string, signal?: AbortSignal) {
  const project = path.join(__dirname, '..', 'native', 'VoiceOverRunner.xcodeproj');
  const log = fs.openSync(path.join(session, 'xcodebuild.log'), 'w', 0o600);
  let child;
  try {
    child = spawn(xcodebuild, [
      'test', '-project', project, '-scheme', 'VoiceOverRunner',
      '-destination', 'platform=macOS,arch=arm64', '-parallel-testing-enabled', 'NO',
      '-derivedDataPath', path.join(session, 'build'),
      '-resultBundlePath', path.join(session, 'VoiceOver.xcresult'),
    ], {
      detached: true,
      env: {
        ...process.env,
        TEST_RUNNER_ACCESSLINT_VOICEOVER_SESSION: session,
        TEST_RUNNER_ACCESSLINT_VOICEOVER_URL: url,
        TEST_RUNNER_ACCESSLINT_VOICEOVER_TOKEN: token,
      },
      stdio: ['ignore', log, log],
    });
  } finally {
    fs.closeSync(log);
  }

  let cancellation: Error | undefined;
  let terminate: ReturnType<typeof setTimeout> | undefined;
  let kill: ReturnType<typeof setTimeout> | undefined;
  const signalGroup = (groupSignal: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, groupSignal);
    } catch (error) {
      if (!hasErrorCode(error, 'ESRCH') && cancellation) {
        cancellation.message += '\nCould not signal XCTest: ' + errorMessage(error);
      }
    }
  };
  function cancel(error: Error) {
    if (cancellation) return;
    cancellation = error;
    try {
      fs.writeFileSync(path.join(session, 'cancel'), '');
    } catch (cause) {
      cancellation.message += '\nCould not notify XCTest of cancellation: ' + errorMessage(cause);
    }
    terminate = setTimeout(() => signalGroup('SIGTERM'), 30_000);
    kill = setTimeout(() => signalGroup('SIGKILL'), 35_000);
  }
  const abort = () => cancel(new Error(errorMessage(signal?.reason), { cause: signal?.reason }));
  const timeout = setTimeout(() => cancel(new Error('VoiceOver session timed out.')), 240_000);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();

  try {
    const status = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    if (cancellation) throw cancellation;
    if (status.code !== 0) {
      throw new Error('XCTest failed (' + (status.signal || 'exit ' + status.code) + ').');
    }
  } finally {
    clearTimeout(timeout);
    clearTimeout(terminate);
    clearTimeout(kill);
    signal?.removeEventListener('abort', abort);
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function captureVoiceOver(
  input: string | URL,
  { signal }: CaptureVoiceOverOptions = {},
): Promise<VoiceOverTranscript> {
  const url = parseURL(input);
  signal?.throwIfAborted();
  checkPlatform();
  const cache = path.join(os.homedir(), 'Library', 'Caches', 'com.accesslint.voiceover');
  fs.mkdirSync(cache, { mode: 0o700, recursive: true });
  const lock = path.join(cache, 'desktop.lock');
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (!hasErrorCode(error, 'EEXIST')) throw error;
    throw new Error('A desktop session holds the lock at ' + lock + '.');
  }

  const token = randomUUID();
  let session: string | undefined;
  let report: Report | undefined;
  let releaseLock = true;
  try {
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    session = fs.mkdtempSync(path.join(os.tmpdir(), 'accesslint-voiceover-'));
    await runXCTest(session, url, token, signal);
    report = readReport(session, token);
    if (!report.restored) throw new Error('XCTest did not verify VoiceOver restoration.');
    const { utterances } = report;
    if (!utterances.length) throw new Error('VoiceOver returned no speech.');
    fs.rmSync(session, { recursive: true, force: true });
    return { url, utterances, voiceOverRestored: true };
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(errorMessage(cause));
    if (session) {
      report ??= readReport(session, token);
      error.message += '\nVoiceOver restoration ' + (report.restored ? 'verified.' : 'unverified.') +
        '\nDiagnostics: ' + session;
      if (!report.restored && report.attemptedEnable) {
        releaseLock = false;
        error.message += '\nDesktop lock retained: ' + lock;
      }
    }
    throw error;
  } finally {
    if (releaseLock) fs.rmSync(lock, { recursive: true, force: true });
  }
}
