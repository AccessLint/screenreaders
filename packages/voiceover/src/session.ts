import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { Browser } from 'playwright';

import { acquireDesktopLock, type DesktopLease } from './desktop-lock';
import {
  createDesktopRun,
  errorMessage,
  parseURL,
  prepareXCTest,
  type VoiceOverCleanup,
  type XCTestRunner,
} from './desktop-runner';
import type { RunnerOperation } from './runner-protocol';
import { createWebKitAttachment, type PlaywrightWebKitPage } from './webkit-attachment';

const idleMs = 60_000;
const lifetimeMs = 300_000;
const startupMs = 120_000;
const commandMs = 20_000;
const commandLimit = 256;
const directions = ['forward', 'backward', 'in', 'out'] as const;

export type VoiceOverDirection = (typeof directions)[number];
export type VoiceOverCommand = { kind: 'read' } | { kind: 'move'; direction: VoiceOverDirection };

export type VoiceOverCommandReceipt =
  | {
      outcome: 'completed';
      dispatch: 'sent';
      speech: string | null;
      source: 'current-speech' | 'move-response';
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
  status(): VoiceOverSessionStatus;
  receipt(id: string): VoiceOverCommandReceipt | { outcome: 'pending' } | undefined;
  run(
    request: { id: string; command: VoiceOverCommand },
    options?: { signal?: AbortSignal },
  ): Promise<VoiceOverCommandReceipt | { outcome: 'pending'; dispatch: 'unknown' }>;
  close(): Promise<VoiceOverCleanup>;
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

function operation(command: VoiceOverCommand): RunnerOperation {
  if (command?.kind === 'read') return 'read';
  if (command?.kind === 'move' && directions.includes(command.direction)) return command.direction;

  throw new Error('Provide read or move with a supported VoiceOver direction.');
}

function blocked(reason: string): VoiceOverCommandReceipt {
  return { outcome: 'blocked', dispatch: 'not-sent', reason };
}

interface CommandRecord {
  operation: RunnerOperation;
  receipt?: VoiceOverCommandReceipt;
}

export async function openVoiceOver(
  input: string | URL,
  { signal }: { signal?: AbortSignal } = {},
): Promise<VoiceOverSession> {
  const url = parseURL(input);
  signal?.throwIfAborted();
  const launch = prepareXCTest();

  return startSession(url, acquireDesktopLock(), launch, signal);
}

export async function attachVoiceOverToWebKit(
  page: PlaywrightWebKitPage,
  { signal }: { signal?: AbortSignal } = {},
): Promise<VoiceOverSession> {
  signal?.throwIfAborted();
  const launch = prepareXCTest();

  const url = parseURL(page.url());
  const attachment = createWebKitAttachment(page);

  return startSession(url, acquireDesktopLock(), launch, signal, attachment);
}

// The runner boundary also lets tests exercise the session protocol without a graphical session.
export async function startSession(
  url: string,
  lock: DesktopLease,
  launch: XCTestRunner,
  openingSignal?: AbortSignal,
  attachment?: ReturnType<typeof createWebKitAttachment>,
): Promise<VoiceOverSession> {
  const desktop = createDesktopRun(lock);
  const { hasEvent } = desktop;

  const stop = new AbortController();
  const expiresAt = Date.now() + lifetimeMs;
  const deadline = performance.now() + lifetimeMs;
  const receipts = new Map<string, CommandRecord>();

  let closeReason: string | undefined;
  let cleanup: VoiceOverCleanup | undefined;
  let idleExpiresAt: number | undefined;
  let idle: NodeJS.Timeout | undefined;
  let busy = false;
  let nextSequence = 1;
  let titleFailure: unknown;
  let keepDiagnostics = false;
  let browser: Browser | undefined;

  async function finish(failure?: unknown): Promise<VoiceOverCleanup> {
    clearTimeout(idle);

    try {
      await attachment?.restoreTitle();
    } catch (error) {
      titleFailure = error;
    }

    let reason = closeReason ?? (failure ? errorMessage(failure) : 'XCTest ended the session.');
    if (browser) {
      try {
        await browser.close();
        desktop.recordBrowserClosed();
      } catch (error) {
        reason += '\nCould not verify WebKit teardown: ' + errorMessage(error);
        keepDiagnostics = true;
      }
    }
    cleanup = desktop.finish(
      reason,
      keepDiagnostics || !!titleFailure || (!!failure && !closeReason),
    );

    return cleanup;
  }

  const finished = Promise.resolve()
    .then(async () => {
      openingSignal?.throwIfAborted();
      if (attachment) {
        desktop.recordBrowser('playwright-owned');
      } else {
        const { webkit } = await import('playwright');
        if (!existsSync(webkit.executablePath())) {
          throw new Error('Install Playwright WebKit with npx playwright install webkit.');
        }

        openingSignal?.throwIfAborted();
        stop.signal.throwIfAborted();
        desktop.recordBrowser('pending');
        browser = await webkit.launch({ headless: false });
        const page = await browser.newPage();
        await page.goto(url);
        attachment = createWebKitAttachment(page);
      }

      openingSignal?.throwIfAborted();
      stop.signal.throwIfAborted();
      await attachment.identify();
      openingSignal?.throwIfAborted();
      stop.signal.throwIfAborted();

      return launch(desktop, {
        signal: stop.signal,
        sessionDeadline: deadline,
        webKitTitleMarker: attachment.marker,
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

  function armIdle() {
    if (closeReason || cleanup) return;

    idleExpiresAt = Date.now() + idleMs;
    idle = setTimeout(() => {
      void close('The VoiceOver session expired while idle.');
    }, idleMs);
  }

  function checkOpen() {
    if (cleanup || closeReason) throw new Error(cleanup?.reason ?? closeReason);
  }

  async function waitFor<T>(
    receive: () => T | undefined,
    deadline: number,
    timeout: string,
    signal?: AbortSignal,
  ): Promise<T> {
    for (;;) {
      const value = receive();

      if (value !== undefined) return value;
      signal?.throwIfAborted();
      checkOpen();
      if (performance.now() >= deadline) throw new Error(timeout);

      await delay(50);
    }
  }

  const startupDeadline = performance.now() + startupMs;

  try {
    await waitFor(
      () => (hasEvent('target-matched') ? true : undefined),
      startupDeadline,
      'XCTest could not match the Playwright page to a foreground WebKit window.',
      openingSignal,
    );

    if (!attachment || !(await attachment.restoreTitle())) {
      throw new Error(
        'The WebKit page title changed before VoiceOver attachment could be confirmed.',
      );
    }

    attachment.verify();
    openingSignal?.throwIfAborted();
    checkOpen();

    if (performance.now() >= startupDeadline) {
      throw new Error('Timed out confirming the Playwright page.');
    }

    desktop.send({ kind: 'ack', event: 'target-matched' });

    await waitFor(
      () => (hasEvent('ready') ? true : undefined),
      startupDeadline,
      'Timed out waiting for macOS VoiceOver to become ready.',
      openingSignal,
    );

    openingSignal?.throwIfAborted();
    checkOpen();
  } catch (error) {
    const receipt = await close(errorMessage(error), true);
    if (titleFailure && titleFailure !== error) {
      throw new VoiceOverStartupError(
        new AggregateError(
          [error, titleFailure],
          errorMessage(error) + '\n' + errorMessage(titleFailure),
        ),
        receipt,
      );
    }

    throw new VoiceOverStartupError(error, receipt);
  }

  armIdle();

  return {
    url,
    capabilities: Object.freeze(['read', 'move']),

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
        if (existing.operation !== op)
          return blocked('This command ID was used for a different command.');

        return existing.receipt
          ? { ...existing.receipt }
          : { outcome: 'pending', dispatch: 'unknown' };
      }

      if (closeReason || cleanup) return blocked('The VoiceOver session is closing or closed.');
      if (busy) return blocked('A VoiceOver command is in progress.');
      if (receipts.size >= commandLimit)
        return blocked('The session command limit was reached. Close the session.');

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
        attachment?.verify();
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
          performance.now() + commandMs,
          'Timed out waiting for the VoiceOver command.',
          signal,
        );

        if (reply.reason === undefined) {
          dispatch = 'sent';
          attachment?.verify();

          record.receipt = {
            outcome: 'completed',
            dispatch: 'sent',
            speech: reply.speech ?? null,
            source: op === 'read' ? 'current-speech' : 'move-response',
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
        record.receipt = {
          outcome: 'interrupted',
          dispatch,
          reason: errorMessage(error),
        };

        // A failed send also closes the session to keep the native sequence in sync.
        void close(record.receipt.reason, true);
      } finally {
        busy = false;
        armIdle();
      }

      return { ...record.receipt };
    },

    close() {
      return close('Closed by the caller.');
    },
  };
}

export async function withVoiceOver<T>(
  url: string | URL,
  use: (session: VoiceOverSession) => Promise<T> | T,
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  return useVoiceOver(await openVoiceOver(url, { signal }), use, signal);
}

export async function withWebKitVoiceOver<T>(
  page: PlaywrightWebKitPage,
  use: (session: VoiceOverSession) => Promise<T> | T,
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  return useVoiceOver(await attachVoiceOverToWebKit(page, { signal }), use, signal);
}

async function useVoiceOver<T>(
  session: VoiceOverSession,
  use: (session: VoiceOverSession) => Promise<T> | T,
  signal?: AbortSignal,
): Promise<T> {
  const cancel = () => {
    void session.close();
  };

  signal?.addEventListener('abort', cancel, { once: true });

  try {
    let value: T;

    try {
      signal?.throwIfAborted();
      value = await use(session);
    } catch (error) {
      const cleanup = await session.close();

      if (cleanup.status !== 'verified') {
        throw new AggregateError(
          [error, cleanup],
          'VoiceOver session failed and cleanup was unverified.',
        );
      }

      throw error;
    }

    const cleanup = await session.close();

    if (cleanup.status !== 'verified') {
      throw new Error('VoiceOver cleanup was unverified. Diagnostics: ' + cleanup.diagnostics);
    }

    signal?.throwIfAborted();
    return value;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
