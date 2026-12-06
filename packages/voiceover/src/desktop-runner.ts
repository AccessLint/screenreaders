import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { cacheDirectory, hasErrorCode, processExists, writeDesktopRecord } from './desktop-lock';
import type { DesktopLease, DesktopRecord } from './desktop-lock';
import type {
  RunnerEvent,
  RunnerMessage,
  RunnerRequest,
  XCTestBootstrap,
  XCTestReply,
} from './runner-protocol';
import { listenForRunner } from './runner-socket';

const xcodebuild = '/usr/bin/xcodebuild';
const scheme = 'VoiceOverRunner';
const destination = 'platform=macOS,arch=arm64';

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

export function prepareXCTest(): XCTestRunner {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('@accesslint/voiceover requires an Apple silicon Mac.');
  }

  const macOS = execFileSync('/usr/bin/sw_vers', { encoding: 'utf8' });

  if (!(Number(macOS.match(/^ProductVersion:\s*(\d+)/m)?.[1]) >= 27)) {
    throw new Error('@accesslint/voiceover requires macOS 27 or later.');
  }

  let developerDir: string;
  let version: string;

  try {
    developerDir =
      process.env.DEVELOPER_DIR ||
      execFileSync('/usr/bin/xcode-select', ['-p'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();

    version = execFileSync(xcodebuild, ['-version'], {
      env: { ...process.env, DEVELOPER_DIR: developerDir },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new Error(
      '@accesslint/voiceover requires a full Xcode installation. Select it with xcode-select or set DEVELOPER_DIR.',
    );
  }

  if (!(Number(version.match(/^Xcode (\d+)/m)?.[1]) >= 27)) {
    throw new Error('@accesslint/voiceover requires Xcode 27 or later.');
  }

  const native = fs.realpathSync(path.join(__dirname, '..', 'native'));
  const key = xcodeBuildKey(native, { developerDir, version, macOS });
  const build = {
    project: path.join(native, 'VoiceOverRunner.xcodeproj'),
    derivedData: path.join(cacheDirectory(), 'xcode', key),
    developerDir,
  };

  return (run, options) => runXCTest(build, run, options);
}

export function xcodeBuildKey(
  native: string,
  { developerDir, version, macOS }: { developerDir: string; version: string; macOS: string },
): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([native, developerDir, version, macOS, scheme, destination]));

  const inputs = fs
    .readdirSync(native, { recursive: true, encoding: 'utf8' })
    .filter(
      (file) =>
        /\.(swift|pbxproj|xcscheme)$/.test(file) && !file.split(path.sep).includes('xcuserdata'),
    )
    .sort();

  for (const file of inputs) {
    const digest = createHash('sha256')
      .update(fs.readFileSync(path.join(native, file)))
      .digest('hex');
    hash.update(JSON.stringify([file, digest]));
  }

  return hash.digest('hex');
}

interface XCTestOptions {
  signal?: AbortSignal;
  sessionDeadline: number;
  webKitTitleMarker: string;
}

export type XCTestRunner = (
  run: ReturnType<typeof createDesktopRun>,
  options: XCTestOptions,
) => Promise<void>;

async function runXCTest(
  build: { project: string; derivedData: string; developerDir: string },
  run: ReturnType<typeof createDesktopRun>,
  options: XCTestOptions,
) {
  options.signal?.throwIfAborted();
  const transport = await listenForRunner({ connected: run.connect, receive: run.receive });

  try {
    await launchXCTest(build, run, options, transport);
  } finally {
    transport.close();
    fs.rmSync(run.file('session.json'), { force: true });
  }
}

async function launchXCTest(
  build: { project: string; derivedData: string; developerDir: string },
  run: ReturnType<typeof createDesktopRun>,
  { signal, sessionDeadline, webKitTitleMarker }: XCTestOptions,
  transport: Awaited<ReturnType<typeof listenForRunner>>,
) {
  signal?.throwIfAborted();
  fs.mkdirSync(build.derivedData, { mode: 0o700, recursive: true });

  const bootstrapPath = run.file('session.json');
  const bootstrap: XCTestBootstrap = {
    version: 4,
    endpoint: transport.endpoint,
    credential: transport.credential,
    webKitTitleMarker,
  };

  fs.writeFileSync(bootstrapPath, JSON.stringify(bootstrap), { mode: 0o600 });

  const log = fs.openSync(run.file('xcodebuild.log'), 'w', 0o600);
  let child: ChildProcess;

  try {
    run.recordXCTest('starting');
    child = spawn(
      xcodebuild,
      [
        'test',
        '-quiet',
        '-project',
        build.project,
        '-scheme',
        scheme,
        '-only-testing:VoiceOverRunnerUITests/VoiceOverRunnerUITests/testWebKitVoiceOver',
        '-destination',
        destination,
        '-parallel-testing-enabled',
        'NO',
        '-derivedDataPath',
        build.derivedData,
        '-resultBundlePath',
        run.file('VoiceOver.xcresult'),
        '-test-timeouts-enabled',
        'YES',
        '-default-test-execution-time-allowance',
        '360',
        '-maximum-test-execution-time-allowance',
        '360',
      ],
      {
        detached: true,
        env: {
          ...process.env,
          DEVELOPER_DIR: build.developerDir,
          TEST_RUNNER_ACCESSLINT_VOICEOVER_BOOTSTRAP: bootstrapPath,
        },
        stdio: ['ignore', log, log],
      },
    );
  } finally {
    fs.closeSync(log);
  }

  const exited = once(child, 'close') as Promise<[number | null, NodeJS.Signals | null]>;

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
      transport.cancel();
    } catch (cause) {
      cancellation.message += '\nCould not notify XCTest of cancellation: ' + errorMessage(cause);
    }

    terminate = setTimeout(() => signalGroup('SIGTERM'), 30_000);
    kill = setTimeout(() => signalGroup('SIGKILL'), 35_000);
  }

  const abort = () => cancel(new Error(errorMessage(signal?.reason), { cause: signal?.reason }));
  const timeout = setTimeout(
    () => cancel(new Error('@accesslint/voiceover XCTest timed out.')),
    Math.max(0, sessionDeadline - performance.now()),
  );

  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();

  try {
    try {
      run.recordXCTest(child.pid ?? null);
    } catch (error) {
      cancel(new Error('Could not record the XCTest process.', { cause: error }));
    }
    const [code, exitSignal] = await exited;
    run.recordXCTest(null);

    if (cancellation) throw cancellation;
    const transportError = transport.error();
    if (transportError) throw transportError;
    if (code !== 0) {
      if (run.hasEvent('enable-failed')) {
        throw new Error(
          'LaunchServices could not start macOS VoiceOver in this graphical session.',
        );
      }
      throw new Error('XCTest failed (' + (exitSignal || 'exit ' + code) + ').');
    }
  } finally {
    clearTimeout(timeout);
    clearTimeout(terminate);
    clearTimeout(kill);
    signal?.removeEventListener('abort', abort);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface VoiceOverCleanup {
  status: 'verified' | 'unverified';
  voiceover: 'restored' | 'unchanged' | 'unverified';
  browser: 'closed' | 'playwright-owned' | 'not-launched' | 'unverified';
  reason: string;
  diagnostics?: string;
}

export function createDesktopRun(lease: DesktopLease) {
  const lock = lease.directory;
  let directory: string | undefined;
  let record: DesktopRecord;

  try {
    directory = fs.mkdtempSync(path.join(fs.realpathSync(path.dirname(lock)), 'run-'));
    record = {
      version: 1,
      runId: path.basename(directory),
      ownerPid: process.pid,
      xcodebuild: null,
      browser: 'untouched',
      voiceover: { state: 'untouched' },
    };
    writeDesktopRecord(lock, record);
  } catch (error) {
    try {
      if (directory) fs.rmSync(directory, { recursive: true, force: true });
      fs.rmSync(lock, { recursive: true, force: true });
    } finally {
      lease.release();
    }
    throw error;
  }

  const session = directory;
  const file = (name: string) => path.join(session, name);
  const events = new Set<RunnerEvent>();
  let reply: XCTestReply | undefined;
  let sender: ((message: RunnerRequest) => void) | undefined;

  function persist(change: Partial<DesktopRecord>) {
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
      case 'target-matched':
        if (record.browser === 'pending') persist({ browser: message.pid });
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
        if (record.voiceover.state !== 'pending') throw new Error('Missing VoiceOver ownership.');
        persist({ voiceover: { ...record.voiceover, state: 'settled' } });
        break;
      case 'restored':
        persist({ voiceover: { state: 'restored' } });
        break;
    }
  }

  function receive(message: RunnerMessage) {
    switch (message.kind) {
      case 'event':
        recordEvent(message);
        events.add(message.event);
        break;
      case 'reply':
        reply = message.reply;
        break;
    }
  }

  function finish(reason: string, keepDiagnostics = false): VoiceOverCleanup {
    try {
      const browser =
        record.browser === 'pending' || typeof record.browser === 'number'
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

      if (!verified || keepDiagnostics) receipt.diagnostics = session;
      if (verified) fs.renameSync(lock, path.join(session, 'desktop-lock'));
      if (verified && !keepDiagnostics) fs.rmSync(session, { recursive: true, force: true });

      return receipt;
    } catch (error) {
      return {
        status: 'unverified',
        browser: record.browser === 'playwright-owned' ? 'playwright-owned' : 'unverified',
        voiceover: 'unverified',
        reason: reason + '\nCould not finalize the desktop lease: ' + errorMessage(error),
        diagnostics: session,
      };
    } finally {
      lease.release();
    }
  }

  return {
    file,
    recordXCTest: (xcodebuild: DesktopRecord['xcodebuild']) => persist({ xcodebuild }),
    recordBrowser: (browser: DesktopRecord['browser']) => persist({ browser }),
    recordBrowserClosed() {
      if (typeof record.browser === 'number' && processExists(record.browser)) {
        throw new Error(`WebKit PID ${record.browser} is still running.`);
      }
      persist({ browser: 'closed' });
    },
    receive,
    finish,
    hasEvent: (event: RunnerEvent) => events.has(event),
    latestReply: () => reply,
    connect(send: (message: RunnerRequest) => void) {
      sender = send;
    },
    send(message: RunnerRequest) {
      if (!sender) throw new Error('The XCTest runner did not connect.');
      sender(message);
    },
  };
}
