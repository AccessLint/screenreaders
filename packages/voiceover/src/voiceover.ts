import { setTimeout as delay } from 'node:timers/promises';
import { runScript } from './apple-script';
import { companionAccess, openCompanionSession } from './companion-client';
import { directions } from './companion-protocol';
import {
  type ActResult,
  createVoiceOverActions,
  desktopCommandSchema,
  type ObserveResult,
  type VoiceOverDesktopCommand,
} from './desktop-actions';
import { acquireDesktopLock, errorMessage, type VoiceOverCleanup } from './desktop-lock';
import { createDesktopRun, parseURL, prepareXCTest } from './desktop-runner';
import {
  applicationIdSchema,
  type RunnerFocusLoss,
  type RunnerOperation,
  type RunnerTarget,
  type XCTestReply,
} from './runner-protocol';
import { createSafariTarget } from './safari-target';

const idleMs = 60_000;
const lifetimeMs = 300_000;
const startupMs = 120_000;
const commandMs = 20_000;
const commandLimit = 256;

export type VoiceOverDirection = (typeof directions)[number];
export type VoiceOverCommand = { kind: 'read' } | { kind: 'move'; direction: VoiceOverDirection };

export type VoiceOverCursorProgress = NonNullable<XCTestReply['cursorProgress']>;
export type VoiceOverCursorProgressSource = NonNullable<XCTestReply['cursorProgressSource']>;

type RejectedReceipt = {
  outcome: 'blocked' | 'interrupted';
  dispatch: 'not-sent' | 'sent' | 'unknown';
  reason: string;
};
export type PendingReceipt = { outcome: 'pending'; dispatch: 'unknown' };

export type VoiceOverCommandReceipt =
  | {
      outcome: 'completed';
      dispatch: 'sent';
      speech: string | null;
      source: 'current-speech' | 'move-response';
      cursorProgress?: VoiceOverCursorProgress;
      cursorProgressSource?: VoiceOverCursorProgressSource;
    }
  | RejectedReceipt;

export type VoiceOverDesktopCommandReceipt = (ObserveResult | ActResult | RejectedReceipt) & {
  dispatch: VoiceOverCommandReceipt['dispatch'];
  reason?: string;
  scopeLost?: true;
};

export type SessionCommand = VoiceOverCommand | VoiceOverDesktopCommand;
export type SessionReceipt = VoiceOverCommandReceipt | VoiceOverDesktopCommandReceipt;
type RunnerReceipt = VoiceOverCommandReceipt & { target?: VoiceOverWindow };

export interface VoiceOverSessionStatus {
  phase: 'ready' | 'busy' | 'closing' | 'closed';
  expiresAt: number;
  idleExpiresAt?: number;
  cleanup?: VoiceOverCleanup;
}

export interface VoiceOverWindow {
  readonly bundleId: string;
  readonly processId: number;
  readonly windowTitle: string;
}

interface VoiceOverSessionControls {
  readonly signal: AbortSignal;
  readonly capabilities: readonly SessionCommand['kind'][];
  currentSpeech(options?: { signal?: AbortSignal }): Promise<string | null>;
  move(direction: VoiceOverDirection, options?: { signal?: AbortSignal }): Promise<string | null>;
  window(options?: { signal?: AbortSignal }): Promise<VoiceOverWindow>;
  status(): VoiceOverSessionStatus;
  receipt(id: string): SessionReceipt | { outcome: 'pending' } | undefined;
  run(
    request: { id: string; command: VoiceOverCommand },
    options?: { signal?: AbortSignal },
  ): Promise<VoiceOverCommandReceipt | PendingReceipt>;
  run(
    request: { id: string; command: SessionCommand },
    options?: { signal?: AbortSignal },
  ): Promise<SessionReceipt | PendingReceipt>;
  close(): Promise<VoiceOverCleanup>;
}

export interface VoiceOverSession extends VoiceOverSessionControls {
  readonly url: string;
}

export interface VoiceOverApplicationSession extends VoiceOverSessionControls {
  readonly applicationId: string;
}

export type VoiceOverTarget = string | URL | { applicationId: string };
type SafariURL = URL | `${'http' | 'https'}://${string}`;
type SessionFor<T extends VoiceOverTarget> = T extends SafariURL
  ? VoiceOverSession
  : T extends { applicationId: string } | `${string}.${string}`
    ? VoiceOverApplicationSession
    : VoiceOverSession | VoiceOverApplicationSession;

export class VoiceOverCommandError extends Error {
  constructor(readonly receipt: Exclude<VoiceOverCommandReceipt, { outcome: 'completed' }>) {
    super(receipt.reason);
    this.name = 'VoiceOverCommandError';
  }
}

export class VoiceOverStartupError extends Error {
  constructor(
    cause: unknown,
    readonly cleanup: VoiceOverCleanup,
  ) {
    super(
      errorMessage(cause) + (cleanup.diagnostics ? '\nDiagnostics: ' + cleanup.diagnostics : ''),
      { cause },
    );
    this.name = 'VoiceOverStartupError';
  }
}

export async function openVoiceOver<T extends VoiceOverTarget>(
  input: T,
  { signal }: { signal?: AbortSignal } = {},
): Promise<SessionFor<T>> {
  return (await openSession(input, signal)).session as SessionFor<T>;
}

function operation(command: VoiceOverCommand): RunnerOperation {
  if (command?.kind === 'read') {
    return 'read';
  }

  if (command?.kind === 'move' && directions.includes(command.direction)) {
    return command.direction;
  }

  throw new Error('Provide read or move with a supported VoiceOver direction.');
}

function blocked(reason: string): RejectedReceipt {
  return { outcome: 'blocked', dispatch: 'not-sent', reason };
}

interface CommandRecord {
  key: string;
  receipt?: SessionReceipt;
}

function parseTarget(input: VoiceOverTarget): { url: string } | { applicationId: string } {
  if (typeof input === 'string') {
    const app = applicationIdSchema.safeParse(input);

    return app.success ? { applicationId: app.data } : { url: parseURL(input) };
  }

  if (input instanceof URL) {
    return { url: parseURL(input) };
  }

  if (!input || !applicationIdSchema.safeParse(input.applicationId).success) {
    throw new Error('Provide a macOS application bundle identifier, such as com.apple.Safari.');
  }

  return { applicationId: input.applicationId };
}

async function openSession(input: VoiceOverTarget, signal?: AbortSignal) {
  const target = parseTarget(input);
  signal?.throwIfAborted();
  const access = companionAccess();
  if (!access) {
    throw new Error('Open VoiceOver Companion and choose Copy SDK Access in Settings.');
  }

  return openCompanionSession(access, target, signal);
}

export async function openLocalSession(input: VoiceOverTarget, openingSignal?: AbortSignal) {
  const target = parseTarget(input);
  const focusLostReason =
    'url' in target
      ? 'The Safari automation window lost focus.'
      : 'The target application window lost focus.';
  openingSignal?.throwIfAborted();
  const launch = prepareXCTest();
  const desktop = createDesktopRun(acquireDesktopLock(), interruptForFocusLoss);
  const { hasEvent } = desktop;
  const desktopActions = createVoiceOverActions(runScript);
  const safari = 'url' in target ? createSafariTarget(target.url, desktop) : undefined;

  const stop = new AbortController();
  const runnerStop = new AbortController();
  const startupTimeout = AbortSignal.timeout(startupMs);
  const startupSignal = AbortSignal.any(
    openingSignal ? [openingSignal, startupTimeout, stop.signal] : [startupTimeout, stop.signal],
  );
  const expiresAt = Date.now() + lifetimeMs;
  const deadline = performance.now() + lifetimeMs;
  const receipts = new Map<string | symbol, CommandRecord>();

  let closeReason: string | undefined;
  let focusLoss: RunnerFocusLoss | undefined;
  let cleanup: VoiceOverCleanup | undefined;
  let idleExpiresAt: number | undefined;
  let idle: NodeJS.Timeout | undefined;
  let busy = false;
  let pendingDesktopCommand: Promise<VoiceOverDesktopCommandReceipt> | undefined;
  let nextSequence = 1;
  let targetFailure: unknown;
  let keepDiagnostics = false;

  async function finish(failure?: unknown): Promise<VoiceOverCleanup> {
    clearTimeout(idle);
    idleExpiresAt = undefined;

    const preserveFailure = failure !== undefined && closeReason === undefined;
    closeReason ??= failure === undefined ? 'XCTest ended the session.' : errorMessage(failure);
    stop.abort(new Error(closeReason));
    // A cancelled AppleScript can still be in flight after XCTest exits.
    await pendingDesktopCommand;

    let reason = closeReason;
    try {
      await safari?.close();
    } catch (error) {
      targetFailure = error;
      reason += `\nCould not complete Safari teardown: ${errorMessage(error)}`;
      keepDiagnostics = true;
    }
    cleanup = desktop.finish(reason, keepDiagnostics || preserveFailure);

    return cleanup;
  }

  const finished = Promise.resolve()
    .then(async () => {
      let runnerTarget: RunnerTarget;
      if ('applicationId' in target) {
        runnerTarget = { kind: 'application', applicationId: target.applicationId };
      } else if (safari) {
        runnerTarget = { kind: 'safari', titleMarker: await safari.identify(startupSignal) };
      } else {
        throw new Error('The Safari WebDriver target is missing.');
      }
      startupSignal.throwIfAborted();

      return launch(desktop, {
        signal: runnerStop.signal,
        sessionDeadline: deadline,
        target: runnerTarget,
      });
    })
    .then(() => finish(), finish);

  function close(reason: string, retainDiagnostics = false): Promise<VoiceOverCleanup> {
    keepDiagnostics ||= retainDiagnostics;

    if (!closeReason && !cleanup) {
      closeReason = reason;
      clearTimeout(idle);
      idleExpiresAt = undefined;
      stop.abort(new Error(reason));

      const cancelRunner = () => runnerStop.abort(stop.signal.reason);
      if (pendingDesktopCommand) {
        // Let the input helper exit before asking XCTest to restore VoiceOver.
        void pendingDesktopCommand.then(cancelRunner, cancelRunner);
      } else {
        cancelRunner();
      }
    }

    return finished;
  }

  function interruptForFocusLoss(event: RunnerFocusLoss) {
    if (!closeReason) {
      focusLoss = event;
      void close(focusLostReason);
    }
  }

  function armIdle() {
    if (closeReason || cleanup) {
      return;
    }

    idleExpiresAt = Date.now() + idleMs;
    idle = setTimeout(() => {
      void close('The VoiceOver session expired while idle.');
    }, idleMs);
  }

  function checkOpen() {
    if (cleanup || closeReason) {
      throw new Error(cleanup?.reason ?? closeReason);
    }
  }

  async function waitFor<T>(
    receive: () => T | undefined,
    signal?: AbortSignal,
    timeout?: { deadline: number; message: string },
  ): Promise<T> {
    for (;;) {
      const value = receive();

      if (value !== undefined) {
        return value;
      }
      signal?.throwIfAborted();
      checkOpen();
      if (timeout && performance.now() >= timeout.deadline) {
        throw new Error(timeout.message);
      }

      await delay(50);
    }
  }

  let startupTimeoutMessage = safari
    ? 'XCTest could not match the page to a foreground Safari window.'
    : 'XCTest could not match the foreground application window.';
  try {
    await waitFor(() => (hasEvent('target-matched') ? true : undefined), startupSignal);

    startupTimeoutMessage = 'Timed out confirming the Safari page.';
    await safari?.confirm(startupSignal);
    startupSignal.throwIfAborted();
    checkOpen();

    desktop.send({ kind: 'ack', event: 'target-matched' });

    startupTimeoutMessage = 'Timed out waiting for macOS VoiceOver to become ready.';
    await waitFor(() => (hasEvent('ready') ? true : undefined), startupSignal);

    startupSignal.throwIfAborted();
    checkOpen();
  } catch (cause) {
    const error =
      startupTimeout.aborted && cause === startupTimeout.reason
        ? new Error(startupTimeoutMessage, { cause })
        : cause;
    const receipt = await close(errorMessage(error), true);
    if (targetFailure && targetFailure !== error) {
      throw new VoiceOverStartupError(
        new AggregateError(
          [error, targetFailure],
          errorMessage(error) + '\n' + errorMessage(targetFailure),
        ),
        receipt,
      );
    }

    throw new VoiceOverStartupError(error, receipt);
  }

  async function runCommand<T extends SessionReceipt>(
    id: string | symbol | undefined,
    key: string,
    signal: AbortSignal | undefined,
    execute: () => Promise<T>,
  ): Promise<T | RejectedReceipt> {
    if (closeReason || cleanup) {
      if (focusLoss) {
        return { outcome: 'interrupted', dispatch: 'not-sent', reason: focusLostReason };
      }

      return blocked('The VoiceOver session is closing or closed.');
    }

    if (busy) {
      return blocked('A VoiceOver command is in progress.');
    }

    if (id !== undefined && receipts.size >= commandLimit) {
      return blocked('The session command limit was reached. Close the session.');
    }

    const record: CommandRecord = { key };
    if (id !== undefined) {
      receipts.set(id, record);
    }

    if (signal?.aborted) {
      const receipt: RejectedReceipt = {
        outcome: 'interrupted',
        dispatch: 'not-sent',
        reason: errorMessage(signal.reason),
      };
      record.receipt = receipt;

      return { ...receipt };
    }

    clearTimeout(idle);
    idleExpiresAt = undefined;
    busy = true;

    try {
      const receipt = await execute();
      record.receipt = receipt;

      return structuredClone(receipt);
    } finally {
      busy = false;
      armIdle();
    }
  }

  async function executeXCTest(op: RunnerOperation, signal?: AbortSignal): Promise<RunnerReceipt> {
    const sequence = nextSequence++;
    let dispatch: VoiceOverCommandReceipt['dispatch'] = 'not-sent';
    let window: VoiceOverWindow | undefined;

    try {
      await safari?.verify(signal);
      checkOpen();
      signal?.throwIfAborted();
      desktop.send({ kind: 'command', sequence, operation: op });
      dispatch = 'unknown';

      const reply = await waitFor(
        () => {
          const value = desktop.latestReply();

          if (value && value.sequence > sequence) {
            throw new Error('XCTest returned an out-of-order VoiceOver reply.');
          }

          return value?.sequence === sequence ? value : undefined;
        },
        signal,
        {
          deadline: performance.now() + commandMs,
          message: 'Timed out waiting for the VoiceOver command.',
        },
      );

      if (reply.reason === undefined) {
        dispatch = 'sent';
        await safari?.verify(signal);
        checkOpen();

        if (op === 'scope') {
          if (!reply.target) {
            throw new Error('XCTest did not identify the foreground window.');
          }
          window = reply.target;
        }

        return {
          outcome: 'completed',
          dispatch: 'sent',
          speech: reply.speech ?? null,
          source: op === 'read' ? 'current-speech' : 'move-response',
          ...(window && { target: window }),
          ...(reply.cursorProgress !== undefined && { cursorProgress: reply.cursorProgress }),
          ...(reply.cursorProgressSource !== undefined && {
            cursorProgressSource: reply.cursorProgressSource,
          }),
        };
      }

      void close(reply.reason, true);

      return { outcome: 'blocked', dispatch: reply.dispatch, reason: reply.reason };
    } catch (error) {
      const interruptedCommand = focusLoss?.command;
      const reason = focusLoss ? focusLostReason : errorMessage(error);
      void close(reason, !focusLoss);

      return {
        outcome: 'interrupted',
        dispatch:
          interruptedCommand?.sequence === sequence ? interruptedCommand.dispatch : dispatch,
        reason,
      };
    }
  }

  function commandWindow(receipt: RunnerReceipt): VoiceOverWindow {
    if (receipt.outcome !== 'completed') {
      throw new VoiceOverCommandError(receipt);
    }

    if (!receipt.target) {
      throw new Error('XCTest did not identify the foreground window.');
    }

    return receipt.target;
  }

  async function executeDesktop(
    command: VoiceOverDesktopCommand,
    commandSignal?: AbortSignal,
  ): Promise<VoiceOverDesktopCommandReceipt> {
    let dispatch: VoiceOverCommandReceipt['dispatch'] = 'not-sent';
    try {
      const signal = commandSignal ? AbortSignal.any([stop.signal, commandSignal]) : stop.signal;
      const window = commandWindow(await executeXCTest('scope', signal));
      signal.throwIfAborted();
      const observation =
        command.kind === 'observe'
          ? await desktopActions.observe(window, { signal })
          : await desktopActions.act(window, command, { signal });
      if ('actionStatus' in observation) {
        dispatch = observation.actionStatus;
      }

      const after = commandWindow(await executeXCTest('scope', signal));
      if (
        after.bundleId !== window.bundleId ||
        after.processId !== window.processId ||
        after.windowTitle !== window.windowTitle
      ) {
        throw new Error('The foreground window title changed during the command.');
      }

      if (observation.outcome === 'interrupted' && dispatch === 'unknown') {
        void close(observation.message ?? 'VoiceOver input delivery was uncertain.');
      }

      return { ...observation, dispatch, reason: observation.message };
    } catch (error) {
      const reason = focusLoss ? focusLostReason : errorMessage(error);
      void close(reason);

      return { outcome: 'interrupted', dispatch, reason, scopeLost: true };
    }
  }

  async function completedCommand(command: VoiceOverCommand, signal?: AbortSignal) {
    const op = operation(command);
    const receipt = await runCommand(Symbol(), op, signal, () => executeXCTest(op, signal));
    if (receipt.outcome !== 'completed') {
      throw new VoiceOverCommandError(receipt);
    }

    return receipt;
  }

  function run(
    request: { id: string; command: VoiceOverCommand },
    options?: { signal?: AbortSignal },
  ): Promise<VoiceOverCommandReceipt | PendingReceipt>;
  function run(
    request: { id: string; command: SessionCommand },
    options?: { signal?: AbortSignal },
  ): Promise<SessionReceipt | PendingReceipt>;
  async function run(
    { id, command }: { id: string; command: SessionCommand },
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<SessionReceipt | PendingReceipt> {
    if (typeof id !== 'string' || !id.trim() || id.length > 256) {
      return blocked('A command ID of 1 to 256 characters is required.');
    }

    let key: string;
    let execute: () => Promise<SessionReceipt>;
    if (command?.kind === 'act' || command?.kind === 'observe') {
      const parsed = desktopCommandSchema.safeParse(command);
      if (!parsed.success) {
        return blocked('Provide a supported VoiceOver action or observation.');
      }

      key = JSON.stringify(parsed.data);
      execute = async () => {
        pendingDesktopCommand = executeDesktop(parsed.data, signal);
        try {
          return await pendingDesktopCommand;
        } finally {
          pendingDesktopCommand = undefined;
        }
      };
    } else {
      const op = operation(command);
      key = op;
      execute = () => executeXCTest(op, signal);
    }

    const existing = receipts.get(id);
    if (existing) {
      if (existing.key !== key) {
        return blocked('This command ID was used for a different command.');
      }

      return existing.receipt
        ? structuredClone(existing.receipt)
        : { outcome: 'pending', dispatch: 'unknown' };
    }

    return runCommand(id, key, signal, execute);
  }

  armIdle();

  const session: VoiceOverSession | VoiceOverApplicationSession = {
    ...target,
    signal: stop.signal,
    capabilities: Object.freeze(['read', 'move', 'observe', 'act']),

    async currentSpeech({ signal } = {}) {
      return (await completedCommand({ kind: 'read' }, signal)).speech;
    },

    async move(direction, { signal } = {}) {
      return (await completedCommand({ kind: 'move', direction }, signal)).speech;
    },

    async window({ signal } = {}) {
      return commandWindow(
        await runCommand(undefined, 'scope', signal, () => executeXCTest('scope', signal)),
      );
    },

    status() {
      return {
        phase: cleanup ? 'closed' : closeReason ? 'closing' : busy ? 'busy' : 'ready',
        expiresAt,
        idleExpiresAt: closeReason || cleanup ? undefined : idleExpiresAt,
        cleanup: cleanup && { ...cleanup },
      };
    },

    receipt(id) {
      const record = receipts.get(id);

      return record?.receipt ? structuredClone(record.receipt) : record && { outcome: 'pending' };
    },

    run,

    close() {
      return close('Closed by the caller.');
    },
  };

  return { session, close, finished, lostFocus: () => focusLoss && focusLostReason };
}

export async function withVoiceOver<T, TInput extends VoiceOverTarget = VoiceOverTarget>(
  input: TInput,
  use: (session: SessionFor<TInput>) => Promise<T> | T,
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  const { session, close, lostFocus } = await openSession(input, signal);

  const cancel = () => {
    void close(errorMessage(signal?.reason), true);
  };

  signal?.addEventListener('abort', cancel, { once: true });

  try {
    let value: T;

    try {
      signal?.throwIfAborted();
      value = await use(session as SessionFor<TInput>);
    } catch (error) {
      const cleanup = await close(errorMessage(error), true);
      const diagnostics = cleanup.diagnostics ? '\nDiagnostics: ' + cleanup.diagnostics : '';

      if (cleanup.status !== 'verified') {
        throw new AggregateError(
          [error, cleanup],
          'VoiceOver session failed and cleanup was unverified.' + diagnostics,
        );
      }

      throw error;
    }

    const cleanup = await session.close();

    if (cleanup.status !== 'verified') {
      throw new Error(
        `${cleanup.reason}\nVoiceOver cleanup was unverified. Diagnostics: ${cleanup.diagnostics}`,
      );
    }

    const focusError = lostFocus();
    if (focusError) {
      throw new Error(focusError);
    }

    signal?.throwIfAborted();

    return value;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
