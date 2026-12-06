import { setTimeout as delay } from 'node:timers/promises';
import { acquireDesktopLock, errorMessage, type VoiceOverCleanup } from './desktop-lock';
import { createDesktopRun, parseURL, prepareXCTest } from './desktop-runner';
import type { RunnerFocusLoss, RunnerOperation, XCTestReply } from './runner-protocol';
import { createSafariTarget } from './safari-target';

const idleMs = 60_000;
const lifetimeMs = 300_000;
const startupMs = 120_000;
const commandMs = 20_000;
const commandLimit = 256;
const captureMoveLimit = 8;
const stalledMovesBeforeProbe = 2;
const focusLostReason = 'The Safari automation window lost focus.';
const directions = ['forward', 'backward', 'in', 'out'] as const;

export type VoiceOverDirection = (typeof directions)[number];
export type VoiceOverCommand = { kind: 'read' } | { kind: 'move'; direction: VoiceOverDirection };

export type VoiceOverCursorProgress = NonNullable<XCTestReply['cursorProgress']>;
export type VoiceOverCursorProgressSource = NonNullable<XCTestReply['cursorProgressSource']>;

export type VoiceOverCommandReceipt =
  | {
      outcome: 'completed';
      dispatch: 'sent';
      speech: string | null;
      source: 'current-speech' | 'move-response';
      cursorProgress?: VoiceOverCursorProgress;
      cursorProgressSource?: VoiceOverCursorProgressSource;
    }
  | {
      outcome: 'blocked' | 'interrupted';
      dispatch: 'not-sent' | 'sent' | 'unknown';
      reason: string;
    };

export interface VoiceOverSessionStatus {
  phase: 'ready' | 'busy' | 'closing' | 'closed';
  expiresAt: number;
  idleExpiresAt?: number;
  cleanup?: VoiceOverCleanup;
}

export interface VoiceOverSession {
  readonly url: string;
  readonly capabilities: readonly VoiceOverCommand['kind'][];
  currentSpeech(options?: { signal?: AbortSignal }): Promise<string | null>;
  move(direction: VoiceOverDirection, options?: { signal?: AbortSignal }): Promise<string | null>;
  status(): VoiceOverSessionStatus;
  receipt(id: string): VoiceOverCommandReceipt | { outcome: 'pending' } | undefined;
  run(
    request: { id: string; command: VoiceOverCommand },
    options?: { signal?: AbortSignal },
  ): Promise<VoiceOverCommandReceipt | { outcome: 'pending'; dispatch: 'unknown' }>;
  close(): Promise<VoiceOverCleanup>;
}

export interface CaptureVoiceOverOptions {
  signal?: AbortSignal;
  endMarker?: string;
}

export interface VoiceOverTranscript {
  url: string;
  utterances: string[];
  voiceOverRestored: true;
  stopReason: 'marker-reached' | 'end-of-content' | 'move-limit';
}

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

export async function openVoiceOver(
  input: string | URL,
  { signal }: { signal?: AbortSignal } = {},
): Promise<VoiceOverSession> {
  return (await openSession(input, signal)).session;
}

export async function withVoiceOver<T>(
  input: string | URL,
  use: (session: VoiceOverSession) => Promise<T> | T,
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  const scope = await openSession(input, signal);

  return useSession(scope, use, { signal });
}

export async function captureVoiceOver(
  input: string | URL,
  { signal, endMarker }: CaptureVoiceOverOptions = {},
): Promise<VoiceOverTranscript> {
  const scope = await openSession(input, signal);
  const { completedCommand } = scope;

  return useSession<VoiceOverTranscript>(
    scope,
    async (session) => {
      const marker = endMarker?.trim();
      const utterances: string[] = [];
      let speech = await session.currentSpeech({ signal });
      if (speech) {
        utterances.push(speech);
      }

      let stalledMoves = 0;
      let stopReason: VoiceOverTranscript['stopReason'] = 'move-limit';
      const markerReached = () => Boolean(marker && speech?.includes(marker));

      for (let moveCount = 0; moveCount < captureMoveLimit && !markerReached(); moveCount++) {
        const probe = stalledMoves >= stalledMovesBeforeProbe;
        const move = await completedCommand(
          { kind: 'move', direction: probe ? 'backward' : 'forward' },
          signal,
        );
        if (probe) {
          if (move.cursorProgress === 'changed') {
            stopReason = 'end-of-content';
            break;
          }
          stalledMoves = 0;
          continue;
        }

        stalledMoves = move.cursorProgress === 'unchanged' ? stalledMoves + 1 : 0;
        speech = move.speech ?? (await session.currentSpeech({ signal }));
        if (speech) {
          utterances.push(speech);
        }
      }

      if (!utterances.length) {
        throw new Error('No speech was captured from macOS VoiceOver.');
      }

      return {
        url: session.url,
        utterances,
        stopReason: markerReached() ? 'marker-reached' : stopReason,
        voiceOverRestored: true,
      };
    },
    { signal, reportDiagnostics: true },
  );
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

function blocked(reason: string): VoiceOverCommandReceipt {
  return { outcome: 'blocked', dispatch: 'not-sent', reason };
}

interface CommandRecord {
  operation: RunnerOperation;
  receipt?: VoiceOverCommandReceipt;
}

async function openSession(input: string | URL, openingSignal?: AbortSignal) {
  const url = parseURL(input);
  openingSignal?.throwIfAborted();
  const launch = prepareXCTest();
  const desktop = createDesktopRun(acquireDesktopLock(), interruptForFocusLoss);
  const { hasEvent } = desktop;
  const target = createSafariTarget(url, desktop);

  const stop = new AbortController();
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
  let nextSequence = 1;
  let targetFailure: unknown;
  let keepDiagnostics = false;

  async function finish(failure?: unknown): Promise<VoiceOverCleanup> {
    clearTimeout(idle);
    idleExpiresAt = undefined;

    const preserveFailure = failure !== undefined && closeReason === undefined;
    closeReason ??= failure === undefined ? 'XCTest ended the session.' : errorMessage(failure);
    let reason = closeReason;
    try {
      await target.close();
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
      const titleMarker = await target.identify(startupSignal);
      startupSignal.throwIfAborted();

      return launch(desktop, {
        signal: stop.signal,
        sessionDeadline: deadline,
        titleMarker,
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

  let startupTimeoutMessage = 'XCTest could not match the page to a foreground Safari window.';
  try {
    await waitFor(() => (hasEvent('target-matched') ? true : undefined), startupSignal);

    startupTimeoutMessage = 'Timed out confirming the Safari page.';
    await target.confirm(startupSignal);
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

  async function runCommand(
    id: string | symbol,
    op: RunnerOperation,
    signal?: AbortSignal,
  ): Promise<VoiceOverCommandReceipt> {
    if (closeReason || cleanup) {
      if (focusLoss) {
        return { outcome: 'interrupted', dispatch: 'not-sent', reason: focusLostReason };
      }

      return blocked('The VoiceOver session is closing or closed.');
    }

    if (busy) {
      return blocked('A VoiceOver command is in progress.');
    }

    if (receipts.size >= commandLimit) {
      return blocked('The session command limit was reached. Close the session.');
    }

    const record: CommandRecord = { operation: op };
    receipts.set(id, record);

    if (signal?.aborted) {
      record.receipt = {
        outcome: 'interrupted',
        dispatch: 'not-sent',
        reason: errorMessage(signal.reason),
      };

      return { ...record.receipt };
    }

    clearTimeout(idle);
    idleExpiresAt = undefined;
    busy = true;

    const sequence = nextSequence++;
    let dispatch: VoiceOverCommandReceipt['dispatch'] = 'not-sent';

    try {
      await target.verify(signal);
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
        await target.verify(signal);
        checkOpen();

        record.receipt = {
          outcome: 'completed',
          dispatch: 'sent',
          speech: reply.speech ?? null,
          source: op === 'read' ? 'current-speech' : 'move-response',
          ...(reply.cursorProgress !== undefined && { cursorProgress: reply.cursorProgress }),
          ...(reply.cursorProgressSource !== undefined && {
            cursorProgressSource: reply.cursorProgressSource,
          }),
        };
      } else {
        record.receipt = {
          outcome: 'blocked',
          dispatch: reply.dispatch,
          reason: reply.reason,
        };

        void close(record.receipt.reason, true);
      }
    } catch (error) {
      const interruptedCommand = focusLoss?.command;
      record.receipt = {
        outcome: 'interrupted',
        dispatch:
          interruptedCommand?.sequence === sequence ? interruptedCommand.dispatch : dispatch,
        reason: focusLoss ? focusLostReason : errorMessage(error),
      };

      // A failed send also closes the session to keep the native sequence in sync.
      void close(record.receipt.reason, !focusLoss);
    } finally {
      busy = false;
      armIdle();
    }

    return { ...record.receipt };
  }

  async function completedCommand(command: VoiceOverCommand, signal?: AbortSignal) {
    const receipt = await runCommand(Symbol(), operation(command), signal);
    if (receipt.outcome !== 'completed') {
      throw new VoiceOverCommandError(receipt);
    }

    return receipt;
  }

  armIdle();

  const session: VoiceOverSession = {
    url,
    capabilities: Object.freeze(['read', 'move']),

    async currentSpeech({ signal } = {}) {
      return (await completedCommand({ kind: 'read' }, signal)).speech;
    },

    async move(direction, { signal } = {}) {
      return (await completedCommand({ kind: 'move', direction }, signal)).speech;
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

      return record?.receipt ? { ...record.receipt } : record && { outcome: 'pending' };
    },

    async run({ id, command }, { signal } = {}) {
      if (typeof id !== 'string' || !id.trim() || id.length > 256) {
        return blocked('A command ID of 1 to 256 characters is required.');
      }

      const op = operation(command);
      const existing = receipts.get(id);

      if (existing) {
        if (existing.operation !== op) {
          return blocked('This command ID was used for a different command.');
        }

        return existing.receipt
          ? { ...existing.receipt }
          : { outcome: 'pending', dispatch: 'unknown' };
      }

      return runCommand(id, op, signal);
    },

    close() {
      return close('Closed by the caller.');
    },
  };

  return { session, completedCommand, close, lostFocus: () => focusLoss !== undefined };
}

async function useSession<T>(
  { session, close, lostFocus }: Awaited<ReturnType<typeof openSession>>,
  use: (session: VoiceOverSession) => Promise<T> | T,
  { signal, reportDiagnostics = false }: { signal?: AbortSignal; reportDiagnostics?: boolean } = {},
): Promise<T> {
  const cancel = () => {
    void close(errorMessage(signal?.reason), true);
  };

  signal?.addEventListener('abort', cancel, { once: true });

  try {
    let value: T;

    try {
      signal?.throwIfAborted();
      value = await use(session);
    } catch (error) {
      const cleanup = await close(errorMessage(error), true);
      const diagnostics = cleanup.diagnostics ? '\nDiagnostics: ' + cleanup.diagnostics : '';

      if (cleanup.status !== 'verified') {
        throw new AggregateError(
          [error, cleanup],
          'VoiceOver session failed and cleanup was unverified.' + diagnostics,
        );
      }

      if (reportDiagnostics && diagnostics) {
        throw new Error(errorMessage(error) + diagnostics, { cause: error });
      }
      throw error;
    }

    const cleanup = await session.close();

    if (cleanup.status !== 'verified') {
      throw new Error(
        `${cleanup.reason}\nVoiceOver cleanup was unverified. Diagnostics: ${cleanup.diagnostics}`,
      );
    }

    if (lostFocus()) {
      throw new Error(focusLostReason);
    }

    signal?.throwIfAborted();

    return value;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
