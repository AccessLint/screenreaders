import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  cacheDirectory,
  createDesktopJournal,
  errorMessage,
  hasErrorCode,
  type DesktopLease,
} from './desktop-lock';
import {
  bootstrapVersion,
  type RunnerEvent,
  type RunnerFocusLoss,
  type RunnerMessage,
  type RunnerRequest,
  type RunnerTarget,
  type XCTestBootstrap,
  type XCTestReply,
} from './runner-protocol';
import { listenForRunner } from './runner-socket';
import {
  configuration,
  destination,
  ensureXCTestProducts,
  scheme,
  xcodeBuildKey,
} from './xcode-build';

const xcodebuild = '/usr/bin/xcodebuild';
const xcrun = '/usr/bin/xcrun';

interface XCTestBuild {
  project: string;
  derivedData: string;
  env: NodeJS.ProcessEnv;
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

export function prepareXCTest(): XCTestRunner {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('@accesslint/voiceover requires an Apple silicon Mac.');
  }

  const macOS = execFileSync('/usr/bin/sw_vers', { encoding: 'utf8' });

  if (!(Number(macOS.match(/^ProductVersion:\s*(\d+)/m)?.[1]) >= 27)) {
    throw new Error('@accesslint/voiceover requires macOS 27 or later.');
  }

  let env: NodeJS.ProcessEnv;
  let version: string;

  try {
    const developerDir =
      process.env.DEVELOPER_DIR ||
      execFileSync('/usr/bin/xcode-select', ['-p'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();

    env = { ...process.env, DEVELOPER_DIR: fs.realpathSync(developerDir) };
    delete env.XCODE_XCCONFIG_FILE;
    delete env.TEST_RUNNER_ACCESSLINT_VOICEOVER_BOOTSTRAP;
    version = commandOutput(xcodebuild, ['-version'], env);
  } catch {
    throw new Error(
      '@accesslint/voiceover requires a full Xcode installation. Select it with xcode-select or set DEVELOPER_DIR.',
    );
  }

  if (!(Number(version.match(/^Xcode (\d+)/m)?.[1]) >= 27)) {
    throw new Error('@accesslint/voiceover requires Xcode 27 or later.');
  }

  const native = fs.realpathSync(path.join(__dirname, '..', 'native'));
  const xcodeTool = (...args: string[]) => commandOutput(xcrun, ['--sdk', 'macosx', ...args], env);
  let key: string;
  try {
    const toolchain = [env.TOOLCHAINS ?? ''];
    for (const compiler of ['swiftc', 'clang']) {
      const executable = fs.realpathSync(xcodeTool('--find', compiler));
      toolchain.push(executable, commandOutput(executable, ['--version'], env));
    }
    const sdk = [
      fs.realpathSync(xcodeTool('--show-sdk-path')),
      xcodeTool('--show-sdk-build-version'),
    ];
    key = xcodeBuildKey(native, {
      developerDir: env.DEVELOPER_DIR ?? '',
      version,
      macOS,
      toolchain,
      sdk,
      destination,
    });
  } catch (cause) {
    throw new Error('Could not identify the selected Xcode toolchain and macOS SDK.', { cause });
  }

  const build: XCTestBuild = {
    project: path.join(native, 'VoiceOverRunner.xcodeproj'),
    derivedData: path.join(cacheDirectory(), 'xcode', key),
    env,
  };

  return (run, options) => runXCTest(build, run, options);
}

function commandOutput(executable: string, args: string[], env: NodeJS.ProcessEnv): string {
  return execFileSync(executable, args, {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

interface XCTestOptions {
  signal?: AbortSignal;
  sessionDeadline: number;
  target: RunnerTarget;
}

export type XCTestRunner = (
  run: ReturnType<typeof createDesktopRun>,
  options: XCTestOptions,
) => Promise<void>;

async function runXCTest(
  build: XCTestBuild,
  run: ReturnType<typeof createDesktopRun>,
  options: XCTestOptions,
) {
  options.signal?.throwIfAborted();
  const timeoutOptions = [
    '-test-timeouts-enabled',
    'YES',
    '-default-test-execution-time-allowance',
    '360',
    '-maximum-test-execution-time-allowance',
    '360',
  ];
  const xctestrun = await ensureXCTestProducts(build.derivedData, async () => {
    const [code, exitSignal] = await runXcodeProcess(
      run,
      'xcodebuild-build.log',
      build.env,
      options,
      [
        'build-for-testing',
        '-quiet',
        '-project',
        build.project,
        '-scheme',
        scheme,
        '-configuration',
        configuration,
        '-sdk',
        'macosx',
        '-destination',
        destination,
        '-parallel-testing-enabled',
        'NO',
        '-derivedDataPath',
        build.derivedData,
        ...timeoutOptions,
      ],
    );
    if (code !== 0) {
      throw new Error(
        `Xcode could not build the VoiceOver runner (${exitSignal ?? `exit ${code}`}).`,
      );
    }
  });

  options.signal?.throwIfAborted();
  const transport = await listenForRunner({ connected: run.connect, receive: run.receive });
  const bootstrapPath = run.file('session.json');

  try {
    const bootstrap: XCTestBootstrap = {
      version: bootstrapVersion,
      endpoint: transport.endpoint,
      credential: transport.credential,
      target: options.target,
    };
    fs.writeFileSync(bootstrapPath, JSON.stringify(bootstrap), { mode: 0o600 });

    const [code, exitSignal] = await runXcodeProcess(
      run,
      'xcodebuild.log',
      { ...build.env, TEST_RUNNER_ACCESSLINT_VOICEOVER_BOOTSTRAP: bootstrapPath },
      options,
      [
        'test-without-building',
        '-quiet',
        '-xctestrun',
        xctestrun,
        '-destination',
        destination,
        '-parallel-testing-enabled',
        'NO',
        '-resultBundlePath',
        run.file('VoiceOver.xcresult'),
        ...timeoutOptions,
      ],
      transport.cancel,
    );

    const transportError = transport.error();
    if (transportError) {
      throw transportError;
    }

    if (code !== 0) {
      if (run.hasEvent('enable-failed')) {
        throw new Error(
          'LaunchServices could not start macOS VoiceOver in this graphical session.',
        );
      }
      throw new Error(`XCTest failed (${exitSignal ?? `exit ${code}`}).`);
    }
  } finally {
    transport.close();
    fs.rmSync(bootstrapPath, { force: true });
  }
}

async function runXcodeProcess(
  run: ReturnType<typeof createDesktopRun>,
  logName: string,
  env: NodeJS.ProcessEnv,
  { signal, sessionDeadline }: XCTestOptions,
  args: string[],
  cancelRunner?: () => void,
) {
  signal?.throwIfAborted();
  const log = fs.openSync(run.file(logName), 'w', 0o600);
  let child: ChildProcess;

  try {
    run.recordXCTest('starting');
    child = spawn(xcodebuild, args, { detached: true, env, stdio: ['ignore', log, log] });
  } finally {
    fs.closeSync(log);
  }

  const exited = once(child, 'close') as Promise<[number | null, NodeJS.Signals | null]>;

  let cancellation: Error | undefined;
  let terminate: ReturnType<typeof setTimeout> | undefined;
  let kill: ReturnType<typeof setTimeout> | undefined;

  const signalGroup = (groupSignal: NodeJS.Signals) => {
    if (!child.pid) {
      return;
    }

    try {
      process.kill(-child.pid, groupSignal);
    } catch (error) {
      if (!hasErrorCode(error, 'ESRCH') && cancellation) {
        cancellation.message += '\nCould not signal XCTest: ' + errorMessage(error);
      }
    }
  };

  function cancel(error: Error) {
    if (cancellation) {
      return;
    }

    cancellation = error;

    try {
      cancelRunner?.();
    } catch (cause) {
      cancellation.message += '\nCould not notify XCTest of cancellation: ' + errorMessage(cause);
    }

    terminate = setTimeout(() => signalGroup('SIGTERM'), cancelRunner ? 30_000 : 0);
    kill = setTimeout(() => signalGroup('SIGKILL'), cancelRunner ? 35_000 : 5_000);
  }

  const abort = () => cancel(new Error(errorMessage(signal?.reason), { cause: signal?.reason }));
  const timeout = setTimeout(
    () => cancel(new Error('@accesslint/voiceover XCTest timed out.')),
    Math.max(0, sessionDeadline - performance.now()),
  );

  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) {
    abort();
  }

  try {
    try {
      run.recordXCTest(child.pid ?? null);
    } catch (error) {
      cancel(new Error('Could not record the XCTest process.', { cause: error }));
    }
    const result = await exited;
    run.recordXCTest(null);

    if (cancellation) {
      throw cancellation;
    }

    return result;
  } finally {
    clearTimeout(timeout);
    clearTimeout(terminate);
    clearTimeout(kill);
    signal?.removeEventListener('abort', abort);
  }
}

export function createDesktopRun(
  lease: DesktopLease,
  onFocusLost?: (event: RunnerFocusLoss) => void,
) {
  const { recordEvent, ...journal } = createDesktopJournal(lease);
  const events = new Set<RunnerEvent>();
  let reply: XCTestReply | undefined;
  let sender: ((message: RunnerRequest) => void) | undefined;

  function receive(message: RunnerMessage) {
    switch (message.kind) {
      case 'event':
        recordEvent(message);
        events.add(message.event);
        if (message.event === 'focus-lost') {
          onFocusLost?.(message);
        }
        break;
      case 'reply':
        reply = message.reply;
        break;
    }
  }

  return {
    ...journal,
    receive,
    hasEvent: (event: RunnerEvent) => events.has(event),
    latestReply: () => reply,
    connect(send: (message: RunnerRequest) => void) {
      sender = send;
    },
    send(message: RunnerRequest) {
      if (!sender) {
        throw new Error('The XCTest runner did not connect.');
      }
      sender(message);
    },
  };
}
