import {
  appleEventsActionSchema,
  desktopCommandSchema,
  navigationCommandSchema,
  rotorCommandSchema,
  type VoiceOverDesktopCommand,
} from './commands';
import {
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
  type VoiceOverDesktopCommandReceipt,
  type VoiceOverSession,
  type VoiceOverSessionOptions,
  VoiceOverStartupError,
  type VoiceOverTarget,
  type VoiceOverWindow,
} from './session';
import { checkAppleEvents, createAppleEventsRunner } from './apple-events-runner';
import { createVoiceOverActions } from './desktop-actions';
import { acquireDesktopLock, createDesktopJournal } from './desktop-lock';
import { createDesktopRunner, prepareXCTest, XCTestCommandError } from './desktop-runner';
import type { RunnerOperation, RunnerReply, RunnerTarget } from './runner-protocol';
import { createSafariTarget } from './safari-target';
import { NavigationBlocked } from './safari-navigation';

const idleMs = 60_000;
const lifetimeMs = 300_000;
// Startup can include building the signed XCTest runner on a fresh Mac.
const startupMs = 180_000;
const commandLimit = 256;

type RunnerReceipt = VoiceOverCommandReceipt & { target?: VoiceOverWindow };

function operation(command: VoiceOverCommand): RunnerOperation {
  const parsed = navigationCommandSchema.safeParse(command);
  if (!parsed.success) {
    throw new Error('Provide read or move with a supported VoiceOver direction.');
  }

  return parsed.data.kind === 'read' ? 'read' : parsed.data.direction;
}

function blocked(reason: string): RejectedReceipt {
  return { outcome: 'blocked', dispatch: 'not-sent', reason };
}

interface CommandRecord {
  key: string;
  receipt?: SessionReceipt;
}

async function prepareAppleEvents(signal?: AbortSignal) {
  try {
    const observer = await checkAppleEvents({ signal });
    signal?.throwIfAborted();

    return observer;
  } catch (error) {
    throw new VoiceOverStartupError(error, {
      status: 'verified',
      voiceover: 'unchanged',
      browser: 'not-launched',
      reason: errorMessage(error),
    });
  }
}

export async function openLocalSession(
  input: VoiceOverTarget,
  {
    signal: openingSignal,
    backend = 'xctest',
    navigation = 'exact-url',
  }: VoiceOverSessionOptions = {},
) {
  const target = parseTarget(input);
  if (backend === 'apple-events' && !('url' in target)) {
    throw new Error('The Apple Events backend requires a Safari URL target.');
  }
  const focusLostReason =
    'url' in target
      ? 'The Safari automation window lost focus.'
      : 'The target application window lost focus.';
  if (backend === 'xctest') {
    openingSignal?.throwIfAborted();
  }
  const xctest = backend === 'xctest' ? prepareXCTest() : undefined;
  const observer = xctest?.observer ?? (await prepareAppleEvents(openingSignal));
  const journal = createDesktopJournal(acquireDesktopLock());
  const runner:
    | ReturnType<typeof createDesktopRunner>
    | ReturnType<typeof createAppleEventsRunner> = xctest
    ? createDesktopRunner(xctest.launch, journal, interruptForFocusLoss)
    : createAppleEventsRunner(observer, journal, interruptForFocusLoss);
  const desktopActions = createVoiceOverActions(observer);
  let safari: ReturnType<typeof createSafariTarget> | undefined;
  if ('url' in target) {
    safari = xctest
      ? createSafariTarget(target.url, journal)
      : createSafariTarget(target.url, journal, navigation);
  }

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
    closeReason ??=
      failure === undefined ? 'The VoiceOver runner ended the session.' : errorMessage(failure);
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
        ...(navigation !== 'exact-url' && safari && { verifyPage: safari.verify }),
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
    ? 'The VoiceOver runner could not match the page to a foreground Safari window.'
    : 'The VoiceOver runner could not match the foreground application window.';
  try {
    await runner.waitForTargetMatch(startupSignal);

    startupTimeoutMessage = 'Timed out confirming the Safari page.';
    await safari?.confirm(startupSignal);
    startupSignal.throwIfAborted();
    checkOpen();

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

  async function executeNavigation(
    op: RunnerOperation,
    commandSignal?: AbortSignal,
  ): Promise<RunnerReceipt> {
    const signal = commandSignal ? AbortSignal.any([stop.signal, commandSignal]) : stop.signal;
    let dispatch: VoiceOverCommandReceipt['dispatch'] = 'not-sent';
    let window: VoiceOverWindow | undefined;

    try {
      if ('rotorOpen' in runner && runner.rotorOpen && op !== 'scope' && op !== 'read') {
        return blocked('Select an item or cancel the rotor before moving the cursor.');
      }

      await safari?.verify(signal);
      checkOpen();
      const reply: RunnerReply = await runner.request(op, signal);

      if (reply.reason === undefined) {
        dispatch = 'sent';
        await safari?.verify(signal);
        checkOpen();

        if (op === 'scope') {
          if (!reply.target) {
            throw new Error('The VoiceOver runner did not identify the foreground window.');
          }
          window = reply.target;
        }

        return {
          outcome: 'completed',
          dispatch: 'sent',
          speech: reply.speech ?? null,
          source: xctest
            ? op === 'read'
              ? 'current-speech'
              : 'move-response'
            : op === 'read'
              ? 'cursor-text'
              : 'move-announcement',
          ...reply.observation,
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
      let cause = error;
      if (error instanceof XCTestCommandError) {
        cause = error.cause;
        dispatch = error.dispatch;
      }

      if (cause instanceof NavigationBlocked) {
        return { outcome: 'blocked', dispatch, reason: cause.message };
      }
      const reason = focusLost ? focusLostReason : errorMessage(error);
      void close(reason, !focusLost);

      return { outcome: 'interrupted', dispatch, reason };
    }
  }

  function commandWindow(receipt: RunnerReceipt): VoiceOverWindow {
    if (receipt.outcome !== 'completed') {
      throw new VoiceOverCommandError(receipt);
    }

    if (!receipt.target) {
      throw new Error('The VoiceOver runner did not identify the foreground window.');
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
      const window = commandWindow(await executeNavigation('scope', signal));
      signal.throwIfAborted();
      const observation =
        command.kind === 'observe'
          ? await desktopActions.observe(window, { signal })
          : await desktopActions.act(window, command, {
              signal,
              sendInput:
                command.action === 'vo-to-keyboard' && window.bundleId === 'com.apple.Safari'
                  ? async () => {
                      const receipt = await executeNavigation('recenter', signal);
                      if (receipt.outcome !== 'completed') {
                        throw new VoiceOverCommandError(receipt);
                      }
                    }
                  : undefined,
            });
      if ('actionStatus' in observation) {
        dispatch = observation.actionStatus;
      }

      const after = commandWindow(await executeNavigation('scope', signal));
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
    const receipt = await runCommand(Symbol(), op, signal, () => executeNavigation(op, signal));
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
    if ((command?.kind === 'act' || command?.kind === 'rotor') && 'act' in runner && safari) {
      const page = safari;
      const schema = command.kind === 'rotor' ? rotorCommandSchema : appleEventsActionSchema;
      const parsed = schema.safeParse(command);
      if (!parsed.success) {
        return blocked('Provide a supported Apple Events action or rotor command.');
      }

      key = JSON.stringify(parsed.data);
      execute = async () => {
        const waiting = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
        const result = await runner.act(parsed.data, waiting, page);
        if (result.outcome === 'interrupted') {
          void close(result.message ?? 'VoiceOver input was interrupted.');
        }

        return { ...result, dispatch: result.actionStatus, reason: result.message };
      };
    } else if (command?.kind === 'rotor') {
      return blocked('Rotor commands require the Apple Events backend.');
    } else if (command?.kind === 'act' || command?.kind === 'observe') {
      if (!xctest) {
        return blocked('The Apple Events backend does not support this command.');
      }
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
      execute = () => executeNavigation(op, signal);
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

  async function preview(signal: AbortSignal) {
    if (!safari || !('preview' in runner)) {
      throw new Error('Preview requires an Apple Events Safari session.');
    }

    return runner.preview(safari, AbortSignal.any([signal, stop.signal]));
  }

  const session: VoiceOverSession | VoiceOverApplicationSession = {
    ...target,
    ...(!xctest && safari && { preview }),
    signal: stop.signal,
    capabilities: Object.freeze(
      xctest ? ['read', 'move', 'observe', 'act'] : ['read', 'move', 'act', 'rotor'],
    ),

    async currentSpeech({ signal } = {}) {
      return (await completedCommand({ kind: 'read' }, signal)).speech;
    },

    async move(direction, { signal } = {}) {
      return (await completedCommand({ kind: 'move', direction }, signal)).speech;
    },

    async window({ signal } = {}) {
      return commandWindow(
        await runCommand(undefined, 'scope', signal, () => executeNavigation('scope', signal)),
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

  return { session, close, lostFocus: () => (focusLost ? focusLostReason : undefined) };
}
