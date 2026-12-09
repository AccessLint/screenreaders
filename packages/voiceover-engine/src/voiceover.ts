import {
  desktopCommandSchema,
  directions,
  errorMessage,
  type PendingReceipt,
  parseTarget,
  type RejectedReceipt,
  type SessionCommand,
  type SessionReceipt,
  type VoiceOverApplicationSession,
  type VoiceOverCleanup,
  type VoiceOverCommand,
  VoiceOverCommandError,
  type VoiceOverCommandReceipt,
  type VoiceOverDesktopCommand,
  type VoiceOverDesktopCommandReceipt,
  type VoiceOverSession,
  VoiceOverStartupError,
  type VoiceOverTarget,
  type VoiceOverWindow,
} from '@accesslint/voiceover-protocol';
import { createVoiceOverActions } from './desktop-actions';
import * as desktopHelpers from './desktop-helpers';
import { acquireDesktopLock, createDesktopJournal } from './desktop-lock';
import { createDesktopRunner, prepareXCTest, XCTestCommandError } from './desktop-runner';
import type { RunnerOperation, RunnerTarget } from './runner-protocol';
import { createSafariTarget } from './safari-target';

const idleMs = 60_000;
const lifetimeMs = 300_000;
// Startup can include building the signed XCTest runner on a fresh Mac.
const startupMs = 180_000;
const commandLimit = 256;

type RunnerReceipt = VoiceOverCommandReceipt & { target?: VoiceOverWindow };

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

export async function openLocalSession(input: VoiceOverTarget, openingSignal?: AbortSignal) {
  const target = parseTarget(input);
  const focusLostReason =
    'url' in target
      ? 'The Safari automation window lost focus.'
      : 'The target application window lost focus.';
  openingSignal?.throwIfAborted();
  const launch = prepareXCTest();
  const journal = createDesktopJournal(acquireDesktopLock());
  const runner = createDesktopRunner(launch, journal, interruptForFocusLoss);
  const desktopActions = createVoiceOverActions(desktopHelpers);
  const safari = 'url' in target ? createSafariTarget(target.url, journal) : undefined;

  const stop = new AbortController();
  const runnerStop = new AbortController();
  const startupTimeout = AbortSignal.timeout(startupMs);
  const startupSignal = AbortSignal.any(
    openingSignal ? [openingSignal, startupTimeout, stop.signal] : [startupTimeout, stop.signal],
  );
  const expiresAt = Date.now() + lifetimeMs;
  const deadline = performance.now() + lifetimeMs;
  const receipts = new Map<string | symbol, CommandRecord>();
  const queuedCommands = new Set<() => Promise<void>>();

  let closeReason: string | undefined;
  let focusLost = false;
  let cleanup: VoiceOverCleanup | undefined;
  let idleExpiresAt: number | undefined;
  let idle: NodeJS.Timeout | undefined;
  let busy = false;
  let pendingDesktopCommand: Promise<VoiceOverDesktopCommandReceipt> | undefined;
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
    cleanup = journal.finish(reason, keepDiagnostics || preserveFailure);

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

      return runner.start({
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

  function interruptForFocusLoss() {
    if (!closeReason) {
      focusLost = true;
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

  let startupTimeoutMessage = safari
    ? 'XCTest could not match the page to a foreground Safari window.'
    : 'XCTest could not match the foreground application window.';
  try {
    await runner.waitForTargetMatch(startupSignal);

    startupTimeoutMessage = 'Timed out confirming the Safari page.';
    await safari?.confirm(startupSignal);
    startupSignal.throwIfAborted();
    checkOpen();

    runner.confirmTarget();

    startupTimeoutMessage = 'Timed out waiting for macOS VoiceOver to become ready.';
    await runner.waitUntilReady(startupSignal);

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

  function startNextCommand() {
    const next = queuedCommands.values().next().value;
    if (next) {
      queuedCommands.delete(next);
      void next();

      return;
    }

    busy = false;
    armIdle();
  }

  async function runCommand<T extends SessionReceipt>(
    id: string | symbol | undefined,
    key: string,
    signal: AbortSignal | undefined,
    execute: () => Promise<T>,
  ): Promise<T | RejectedReceipt> {
    if (closeReason || cleanup) {
      if (focusLost) {
        return { outcome: 'interrupted', dispatch: 'not-sent', reason: focusLostReason };
      }

      return blocked('The VoiceOver session is closing or closed.');
    }

    if (id !== undefined && receipts.size >= commandLimit) {
      return blocked('The session command limit was reached. Close the session.');
    }

    const record: CommandRecord = { key };
    if (id !== undefined) {
      receipts.set(id, record);
    }

    const waiting = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;

    function interrupt(): RejectedReceipt {
      const receipt: RejectedReceipt = {
        outcome: 'interrupted',
        dispatch: 'not-sent',
        reason: errorMessage(waiting.reason),
      };
      record.receipt = receipt;

      return { ...receipt };
    }

    if (waiting.aborted) {
      return interrupt();
    }

    return new Promise<T | RejectedReceipt>((resolve, reject) => {
      function cancel() {
        queuedCommands.delete(start);
        resolve(interrupt());
      }

      async function start() {
        waiting.removeEventListener('abort', cancel);
        try {
          const receipt = await execute();
          record.receipt = receipt;
          resolve(structuredClone(receipt));
        } catch (error) {
          reject(error);
        } finally {
          startNextCommand();
        }
      }

      if (busy) {
        queuedCommands.add(start);
        waiting.addEventListener('abort', cancel, { once: true });
      } else {
        clearTimeout(idle);
        idleExpiresAt = undefined;
        busy = true;
        void start();
      }
    });
  }

  async function executeXCTest(
    op: RunnerOperation,
    commandSignal?: AbortSignal,
  ): Promise<RunnerReceipt> {
    const signal = commandSignal ? AbortSignal.any([stop.signal, commandSignal]) : stop.signal;
    let dispatch: VoiceOverCommandReceipt['dispatch'] = 'not-sent';
    let window: VoiceOverWindow | undefined;

    try {
      await safari?.verify(signal);
      checkOpen();
      const reply = await runner.request(op, signal);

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
      const reason = focusLost ? focusLostReason : errorMessage(error);
      void close(reason, !focusLost);

      return {
        outcome: 'interrupted',
        dispatch: error instanceof XCTestCommandError ? error.dispatch : dispatch,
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
          : await desktopActions.act(window, command, {
              signal,
              sendInput:
                command.action === 'vo-to-keyboard' && window.bundleId === 'com.apple.Safari'
                  ? async () => {
                      const receipt = await executeXCTest('recenter', signal);
                      if (receipt.outcome !== 'completed') {
                        throw new VoiceOverCommandError(receipt);
                      }
                    }
                  : undefined,
            });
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
      const reason = focusLost ? focusLostReason : errorMessage(error);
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

  return { session, close, finished, lostFocus: () => (focusLost ? focusLostReason : undefined) };
}
