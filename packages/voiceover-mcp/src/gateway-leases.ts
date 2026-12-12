import { lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { VoiceOverCleanup } from '@accesslint/voiceover';
import { createVoiceOverSessions, type HostedCommandRequest } from './voiceover-sessions.js';

type Output = Record<string, unknown>;
type Lease = {
  id: string;
  principal: string;
  expiresAt: number;
  idleUntil: number;
  sessions: ReturnType<typeof createVoiceOverSessions>;
  startup: AbortController;
  dispatched: boolean;
  opening: Promise<Output>;
  started: boolean;
  closing?: Promise<void>;
  busy: boolean;
};
const idleMs = 45_000;
const lifetimeMs = 5 * 60_000;
const receiptLimit = 256;

function unavailable() {
  return { outcome: 'missing' };
}

function cleanupReceipt(cleanup?: VoiceOverCleanup) {
  if (!cleanup) {
    return { status: 'unverified' };
  }
  const verified =
    cleanup.status === 'verified' &&
    (cleanup.browser === 'closed' || cleanup.browser === 'not-launched') &&
    (cleanup.voiceover === 'restored' || cleanup.voiceover === 'unchanged');

  return {
    status: verified ? 'verified' : 'unverified',
    browser: cleanup.browser,
    voiceover: cleanup.voiceover,
  };
}

export function createGatewayLeases(
  stateDirectory: string,
  testUrl: string,
  open: Parameters<typeof createVoiceOverSessions>[0],
) {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const state = lstatSync(stateDirectory);
  if (!state.isDirectory() || state.uid !== process.getuid?.() || state.mode & 0o077) {
    throw new Error('The gateway state directory must be private and owned by its service user.');
  }

  const marker = join(stateDirectory, 'desktop.lease');
  const permitted = new URL(testUrl).href;
  const completed = new Map<string, { principal: string; receipt: Output }>();
  let active: Lease | undefined;
  let stopping = false;

  function finish(lease: Lease, receipt: Output, reusable: boolean) {
    if (active !== lease) {
      return;
    }
    active = undefined;
    completed.set(lease.id, { principal: lease.principal, receipt });
    if (completed.size > receiptLimit) {
      const oldest = completed.keys().next().value;
      if (oldest !== undefined) {
        completed.delete(oldest);
      }
    }

    if (reusable) {
      try {
        unlinkSync(marker);
      } catch {
        console.error('Could not release the hosted VoiceOver desktop lease.');
      }
    } else {
      console.error('The hosted VoiceOver desktop needs cleanup verification before reuse.');
    }
  }

  function close(lease: Lease) {
    lease.closing ??= (async () => {
      lease.startup.abort(new Error('The hosted VoiceOver session is closing.'));
      const { sessions } = lease;
      const timeout = new AbortController();
      const inspectCleanup = async () => {
        await lease.opening;
        if (active !== lease) {
          return cleanupReceipt();
        }
        await sessions.shutdown();
        const status = sessions.status(lease.id);

        return cleanupReceipt('cleanup' in status ? status.cleanup : undefined);
      };
      let cleanup: ReturnType<typeof cleanupReceipt>;
      try {
        cleanup = await Promise.race([
          inspectCleanup(),
          delay(35_000, cleanupReceipt(), { signal: timeout.signal }),
        ]);
      } catch {
        cleanup = cleanupReceipt();
      } finally {
        timeout.abort();
      }
      finish(
        lease,
        { sessionId: lease.id, phase: 'closed', cleanup },
        cleanup.status === 'verified',
      );
    })();

    return lease.closing;
  }

  function scheduleClose(lease: Lease) {
    void close(lease).catch(() => {
      console.error('Could not finish closing the hosted VoiceOver session.');
    });
  }

  const sweep = setInterval(() => {
    if (active?.started && Date.now() >= Math.min(active.idleUntil, active.expiresAt)) {
      scheduleClose(active);
    }
  }, 1000);
  sweep.unref();

  function allocate(principal: string, id: string): Lease | undefined {
    if (active) {
      return;
    }

    try {
      writeFileSync(marker, `${id}\n`, { flag: 'wx', mode: 0o600, flush: true });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        return;
      }

      throw error;
    }

    const now = Date.now();
    const lease: Lease = {
      id,
      principal,
      expiresAt: now + lifetimeMs,
      idleUntil: now + idleMs,
      startup: new AbortController(),
      dispatched: false,
      sessions: createVoiceOverSessions(
        (target, options) => {
          options.signal.throwIfAborted();
          lease.dispatched = true;

          return open(target, options);
        },
        () => scheduleClose(lease),
      ),
      opening: Promise.resolve({}),
      started: false,
      busy: false,
    };

    active = lease;

    return lease;
  }

  function owned(principal: string, id: string) {
    return active?.id === id && active.principal === principal ? active : undefined;
  }

  function terminal(principal: string, id: string) {
    const entry = completed.get(id);

    return entry?.principal === principal ? entry.receipt : unavailable();
  }

  return {
    idleReport(reservation: string | null, canReleaseIdle: boolean) {
      if (!reservation || active || (!completed.has(reservation) && !canReleaseIdle)) {
        return {};
      }
      try {
        lstatSync(marker);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return { reservation, idle: true, completed: completed.has(reservation) };
        }
        throw error;
      }

      return {};
    },

    async open(
      principal: string,
      input: string,
      signal: AbortSignal,
      id: string,
      openUntil?: number,
    ) {
      if (URL.parse(input)?.href !== permitted) {
        return { outcome: 'blocked', reason: 'The test URL is outside the gateway allowlist.' };
      }

      if (stopping || signal.aborted) {
        return { outcome: 'blocked', reason: 'The gateway cannot start this session.' };
      }

      if ((openUntil !== undefined && Date.now() >= openUntil * 1000) || completed.has(id)) {
        return { outcome: 'blocked', reason: 'The reservation has expired or already finished.' };
      }
      const lease = allocate(principal, id);
      if (!lease) {
        return { outcome: 'busy', reason: 'The VoiceOver desktop is unavailable.' };
      }

      const { sessions } = lease;
      lease.opening = (async () => {
        try {
          const reply = await sessions.open(new URL(permitted), {
            sessionId: lease.id,
            signal: AbortSignal.any([signal, lease.startup.signal, AbortSignal.timeout(120_000)]),
          });
          if (reply.outcome === 'opened') {
            lease.started = true;
            lease.idleUntil = Date.now() + idleMs;

            return {
              outcome: 'opened',
              phase: 'ready',
              sessionId: lease.id,
              url: permitted,
              capabilities: ['read', 'move'],
              expiresAt: lease.expiresAt,
              idleExpiresAt: lease.idleUntil,
            };
          }

          const busy = reply.outcome === 'busy';
          const cleanup = cleanupReceipt('cleanup' in reply ? reply.cleanup : undefined);
          await sessions.shutdown();
          finish(lease, unavailable(), !lease.dispatched || busy || cleanup.status === 'verified');

          return {
            outcome: busy ? 'busy' : 'blocked',
            reason: 'The desktop could not open a VoiceOver session.',
          };
        } catch {
          await sessions.shutdown();
          finish(lease, unavailable(), !lease.dispatched);

          return { outcome: 'blocked', reason: 'The desktop could not open a VoiceOver session.' };
        }
      })();

      const output = await lease.opening;
      if (lease.started && (signal.aborted || stopping)) {
        scheduleClose(lease);
      }

      return output;
    },

    async command(
      principal: string,
      { sessionId, commandId, command }: HostedCommandRequest,
      signal: AbortSignal,
    ) {
      const lease = owned(principal, sessionId);
      if (!lease?.started) {
        return { ...unavailable(), dispatch: 'not-sent' };
      }

      if (lease.closing || Date.now() >= Math.min(lease.idleUntil, lease.expiresAt)) {
        scheduleClose(lease);

        return { outcome: 'blocked', dispatch: 'not-sent', reason: 'The session is closing.' };
      }

      if (lease.busy) {
        return { outcome: 'busy', dispatch: 'not-sent' };
      }

      lease.busy = true;
      lease.idleUntil = Date.now() + idleMs;
      try {
        const reply = await lease.sessions.command({ sessionId, commandId, command }, { signal });
        if (signal.aborted || (reply.outcome === 'interrupted' && reply.dispatch === 'unknown')) {
          scheduleClose(lease);
        }

        return {
          sessionId,
          commandId,
          outcome: reply.outcome,
          dispatch: reply.dispatch,
          speech: 'speech' in reply ? reply.speech : undefined,
          source: 'source' in reply ? reply.source : undefined,
          cursorProgress: 'cursorProgress' in reply ? reply.cursorProgress : undefined,
        };
      } catch {
        scheduleClose(lease);

        return { outcome: 'interrupted', dispatch: 'unknown' };
      } finally {
        lease.busy = false;
      }
    },

    status(principal: string, id: string) {
      const lease = owned(principal, id);
      if (!lease) {
        return terminal(principal, id);
      }

      return {
        sessionId: id,
        phase: lease.closing ? 'closing' : lease.busy ? 'busy' : 'ready',
        expiresAt: lease.expiresAt,
        idleExpiresAt: lease.idleUntil,
      };
    },

    close(principal: string, id: string) {
      const lease = owned(principal, id);
      if (!lease) {
        return terminal(principal, id);
      }
      scheduleClose(lease);

      return { sessionId: id, phase: 'closing' };
    },

    async shutdown() {
      stopping = true;
      clearInterval(sweep);
      if (active) {
        await close(active);
      }
    },
  };
}
