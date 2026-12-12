import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { errorMessage } from './session';

import { cacheDirectory, hasErrorCode, type createDesktopJournal } from './desktop-lock';
import {
  bootstrapVersion,
  type RunnerMessage,
  type RunnerOperation,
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
  observerPath,
  scheme,
  xcodeBuildKey,
} from './xcode-build';

const xcodebuild = '/usr/bin/xcodebuild';
const xcrun = '/usr/bin/xcrun';
const commandMs = 20_000;
const timeoutOptions = [
  '-test-timeouts-enabled',
  'YES',
  '-default-test-execution-time-allowance',
  '360',
  '-maximum-test-execution-time-allowance',
  '360',
];

interface XCTestBuild {
  project: string;
  derivedData: string;
  env: NodeJS.ProcessEnv;
}

export function resolveXCTestBuild(): XCTestBuild {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('VoiceOver SDK requires an Apple silicon Mac.');
  }

  const macOS = execFileSync('/usr/bin/sw_vers', { encoding: 'utf8' });

  if (!(Number(macOS.match(/^ProductVersion:\s*(\d+)/m)?.[1]) >= 27)) {
    throw new Error('VoiceOver SDK requires macOS 27 or later.');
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
      'VoiceOver SDK requires a full Xcode installation. Select it with xcode-select or set DEVELOPER_DIR.',
    );
  }

  if (!(Number(version.match(/^Xcode (\d+)/m)?.[1]) >= 27)) {
    throw new Error('VoiceOver SDK requires Xcode 27 or later.');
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

  return {
    project: path.join(native, 'VoiceOverRunner.xcodeproj'),
    derivedData: path.join(cacheDirectory(), 'xcode', key),
    env,
  };
}

export function xcodeBuildArguments({ project, derivedData }: XCTestBuild): string[] {
  return [
    'build-for-testing',
    '-quiet',
    '-project',
    project,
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
    derivedData,
    ...timeoutOptions,
  ];
}

export function prepareXCTest() {
  const build = resolveXCTestBuild();
  const launch: XCTestRunner = (run, options) => runXCTest(build, run, options);

  return { launch, observer: observerPath(build.derivedData) };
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

type DesktopJournal = ReturnType<typeof createDesktopJournal>;

interface XCTestRun extends Pick<DesktopJournal, 'file' | 'recordXCTest'> {
  connect(send: (message: RunnerRequest) => void): void;
  receive(message: RunnerMessage): void;
  fail(error: Error): void;
}

type XCTestRunner = (run: XCTestRun, options: XCTestOptions) => Promise<void>;

async function runXCTest(build: XCTestBuild, run: XCTestRun, options: XCTestOptions) {
  options.signal?.throwIfAborted();
  const xctestrun = await ensureXCTestProducts({ ...build, signal: options.signal }, async () => {
    const [code, exitSignal] = await runXcodeProcess(
      run,
      'xcodebuild-build.log',
      build.env,
      options,
      xcodeBuildArguments(build),
    );
    if (code !== 0) {
      throw new Error(
        `Xcode could not build the VoiceOver runner (${exitSignal ?? `exit ${code}`}).`,
      );
    }
  });

  options.signal?.throwIfAborted();
  let enableFailed = false;
  const transport = await listenForRunner({
    connected: run.connect,
    failed: run.fail,
    receive(message) {
      if (message.kind === 'event' && message.event === 'enable-failed') {
        enableFailed = true;
      }
      run.receive(message);
    },
  });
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
      if (enableFailed) {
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
  run: Pick<XCTestRun, 'file' | 'recordXCTest'>,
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
    () => cancel(new Error('VoiceOver SDK XCTest timed out.')),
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

type ReadinessEvent = 'target-matched' | 'ready';

interface PendingCommand {
  sequence: number;
  focusDispatch?: XCTestReply['dispatch'];
  resolve(reply: XCTestReply): void;
  reject(cause: unknown): void;
}

export class XCTestCommandError extends Error {
  constructor(
    cause: unknown,
    readonly dispatch: XCTestReply['dispatch'],
  ) {
    super(errorMessage(cause), { cause });
  }
}

export function createDesktopRunner(
  launch: XCTestRunner,
  journal: DesktopJournal,
  onFocusLost: () => void,
) {
  const ready = new Set<ReadinessEvent>();
  const events = new EventEmitter();
  const disconnected = new AbortController();
  let nextSequence = 1;
  let pending: PendingCommand | undefined;
  let sender: ((message: RunnerRequest) => void) | undefined;

  function receive(message: RunnerMessage) {
    if (message.kind === 'reply') {
      if (pending && message.reply.sequence === pending.sequence) {
        pending.resolve(message.reply);
      } else if (message.reply.sequence >= nextSequence) {
        throw new Error('XCTest returned an out-of-order VoiceOver reply.');
      }

      return;
    }

    journal.recordEvent(message);
    if (message.event === 'target-matched' || message.event === 'ready') {
      ready.add(message.event);
      events.emit(message.event);
    } else if (message.event === 'focus-lost') {
      if (pending && message.command?.sequence === pending.sequence) {
        pending.focusDispatch = message.command.dispatch;
      }
      onFocusLost();
    }
  }

  function send(message: RunnerRequest) {
    if (!sender) {
      throw new Error('The XCTest runner did not connect.');
    }
    sender(message);
  }

  async function waitFor(event: ReadinessEvent, signal: AbortSignal) {
    const waiting = AbortSignal.any([signal, disconnected.signal]);
    waiting.throwIfAborted();
    if (ready.has(event)) {
      return;
    }

    try {
      await once(events, event, { signal: waiting });
    } catch (error) {
      waiting.throwIfAborted();
      throw error;
    }
  }

  async function request(operation: RunnerOperation, signal: AbortSignal): Promise<XCTestReply> {
    const timeout = AbortSignal.timeout(commandMs);
    const waiting = AbortSignal.any([signal, disconnected.signal, timeout]);
    let dispatch: XCTestReply['dispatch'] = 'not-sent';
    let command: PendingCommand | undefined;
    const abort = () => {
      const reason =
        waiting.reason === timeout.reason
          ? new Error('Timed out waiting for the VoiceOver command.')
          : waiting.reason;
      command?.reject(reason);
    };

    try {
      waiting.throwIfAborted();
      if (pending) {
        throw new Error('An XCTest command is already in progress.');
      }
      const sequence = nextSequence++;

      return await new Promise<XCTestReply>((resolve, reject) => {
        command = { sequence, resolve, reject };
        pending = command;
        waiting.addEventListener('abort', abort, { once: true });
        send({ kind: 'command', sequence, operation });
        dispatch = 'unknown';
      });
    } catch (error) {
      throw new XCTestCommandError(error, command?.focusDispatch ?? dispatch);
    } finally {
      waiting.removeEventListener('abort', abort);
      if (command) {
        pending = undefined;
      }
    }
  }

  return {
    async start(options: XCTestOptions) {
      try {
        await launch(
          {
            file: journal.file,
            recordXCTest: journal.recordXCTest,
            connect(send) {
              sender = send;
            },
            receive,
            fail: (error) => disconnected.abort(error),
          },
          options,
        );
      } catch (error) {
        disconnected.abort(error);
        throw error;
      } finally {
        disconnected.abort(new Error('XCTest ended the session.'));
      }
    },
    waitForTargetMatch: (signal: AbortSignal) => waitFor('target-matched', signal),
    confirmTarget: () => send({ kind: 'ack', event: 'target-matched' }),
    waitUntilReady: (signal: AbortSignal) => waitFor('ready', signal),
    request,
  };
}
