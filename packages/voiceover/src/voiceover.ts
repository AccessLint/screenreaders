import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const usage = 'Usage: voiceover open <url>';
const xcodebuild = '/usr/bin/xcodebuild';

type Command = { command: 'help' } | { command: 'open'; url: string };

interface Report {
  utterances: string[];
  restored: boolean;
  attemptedEnable: boolean;
}

export class SessionCancellation extends Error {
  constructor(message: string, readonly exitCode: number) {
    super(message);
  }
}

function parseURL(value: string) {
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

async function runXCTest(session: string, url: string, token: string) {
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

  let cancellation: SessionCancellation | undefined;
  let terminate: ReturnType<typeof setTimeout> | undefined;
  let kill: ReturnType<typeof setTimeout> | undefined;
  const signalGroup = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (!hasErrorCode(error, 'ESRCH')) console.error(errorMessage(error));
    }
  };
  function cancel(reason: string, exitCode: number) {
    if (cancellation) return;
    cancellation = new SessionCancellation(reason, exitCode);
    try {
      fs.writeFileSync(path.join(session, 'cancel'), '');
    } catch (error) {
      console.error('Could not notify XCTest of cancellation: ' + errorMessage(error));
    }
    terminate = setTimeout(() => signalGroup('SIGTERM'), 30_000);
    kill = setTimeout(() => signalGroup('SIGKILL'), 35_000);
  }
  const interrupt = () => cancel('VoiceOver session interrupted.', 130);
  const stop = () => cancel('VoiceOver session stopped.', 143);
  const timeout = setTimeout(() => cancel('VoiceOver session timed out.', 1), 240_000);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', stop);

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
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', stop);
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function open(url: string) {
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
    await runXCTest(session, url, token);
    report = readReport(session, token);
    if (!report.restored) throw new Error('XCTest did not verify VoiceOver restoration.');
    const { utterances } = report;
    if (!utterances.length) throw new Error('VoiceOver returned no speech.');
    fs.rmSync(session, { recursive: true, force: true });
    console.log(JSON.stringify({ url, utterances, voiceOverRestored: true }));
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

export function parseCommand(args: readonly string[]): Command {
  const [command, value] = args;
  if (args.length === 1 && (command === '-h' || command === '--help')) {
    return { command: 'help' };
  }
  if (args.length !== 2 || command !== 'open' || value === undefined) throw new Error(usage);
  return { command: 'open', url: parseURL(value) };
}

export async function main(args: readonly string[]) {
  const request = parseCommand(args);
  if (request.command === 'help') {
    console.log(usage);
    return;
  }
  await open(request.url);
}
