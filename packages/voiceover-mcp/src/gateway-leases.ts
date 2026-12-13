import { setTimeout as delay } from 'node:timers/promises';
import {
  VoiceOverStartupError,
  createVoiceOverReservation,
  type VoiceOverCleanup,
  type appleEventsCommandSchema,
  type VoiceOverSession,
  type VoiceOverSessionOptions,
} from '@accesslint/voiceover';
import type { z } from 'zod/v4';
import { testUrlSchema } from './config.js';
import { createSessionView } from './session-view.js';

type Navigation = VoiceOverSessionOptions['navigation'];
type OpenSession = (
  url: URL,
  options: { signal: AbortSignal; navigation?: Navigation },
) => Promise<VoiceOverSession>;
type CommandRequest = {
  sessionId: string;
  commandId: string;
  command: z.infer<typeof appleEventsCommandSchema>;
};
type Output = Record<string, unknown> & { cleanup?: ReturnType<typeof cleanupReceipt> };
type Lease = {
  id: string;
  principal: string;
  expiresAt: number;
  idleUntil: number;
  session?: VoiceOverSession;
  view: ReturnType<typeof createSessionView>;
  startup: AbortController;
  opening: Promise<VoiceOverSession>;
  closing?: Promise<void>;
};
const idleMs = 45_000;
const lifetimeMs = 5 * 60_000;
const receiptLimit = 256;

function cleanupRequired() {
  return {
    outcome: 'cleanup-required',
    reason:
      'Desktop cleanup could not be verified. Inspect the worker’s VoiceOver diagnostics before retrying.',
  };
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code;
}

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
  targetPolicy: URL | 'per-session',
  openSession: OpenSession,
) {
  const desktop = createVoiceOverReservation(stateDirectory);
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
        desktop.release();
      } catch {
        console.error('Could not release the hosted VoiceOver desktop lease.');
      }
    } else {
      console.error('The hosted VoiceOver desktop needs cleanup verification before reuse.');
    }
  }

  function close(lease: Lease) {
    lease.closing ??= (async () => {
      lease.view.close();
      lease.startup.abort(new Error('The hosted VoiceOver session is closing.'));
      const timeout = new AbortController();
      const inspectCleanup = async () => {
        const session = await lease.opening;

        return cleanupReceipt(await session.close());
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
    if (active?.session && Date.now() >= Math.min(active.idleUntil, active.expiresAt)) {
      scheduleClose(active);
    }
  }, 1000);
  sweep.unref();

  function allocate(
    principal: string,
    id: string,
    signal: AbortSignal,
    target: URL,
    navigation?: Navigation,
  ): Lease | undefined {
    if (active) {
      return;
    }

    desktop.acquire(id);

    const now = Date.now();
    const startup = new AbortController();
    const openingSignal = AbortSignal.any([signal, startup.signal, AbortSignal.timeout(120_000)]);
    const lease: Lease = {
      id,
      principal,
      expiresAt: now + lifetimeMs,
      idleUntil: now + lifetimeMs,
      startup,
      view: createSessionView(),
      opening: Promise.resolve().then(() =>
        openSession(target, { signal: openingSignal, navigation }),
      ),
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

      return desktop.idle()
        ? { reservation, idle: true, completed: completed.has(reservation) }
        : {};
    },

    async open(
      principal: string,
      input: string,
      signal: AbortSignal,
      id: string,
      openUntil?: number,
      navigation?: Navigation,
    ) {
      const validated = testUrlSchema.safeParse(input);
      if (!validated.success) {
        return { outcome: 'blocked', reason: 'Supply an HTTP or HTTPS URL without credentials.' };
      }
      const target = new URL(validated.data);
      if (targetPolicy !== 'per-session' && target.href !== targetPolicy.href) {
        return { outcome: 'blocked', reason: 'The test URL is outside the gateway allowlist.' };
      }

      if (stopping || signal.aborted) {
        return { outcome: 'blocked', reason: 'The gateway cannot start this session.' };
      }

      if ((openUntil !== undefined && Date.now() >= openUntil * 1000) || completed.has(id)) {
        return { outcome: 'blocked', reason: 'The reservation has expired or already finished.' };
      }
      let lease: Lease | undefined;
      try {
        lease = allocate(principal, id, signal, target, navigation);
      } catch (error) {
        if (!hasCode(error, 'VOICEOVER_DESKTOP_BUSY')) {
          console.error(
            'Could not reserve the VoiceOver desktop.',
            error instanceof Error ? error.message : 'Unknown error',
          );

          return cleanupRequired();
        }
      }
      if (!lease) {
        return { outcome: 'busy', reason: 'The VoiceOver desktop is unavailable.' };
      }

      let session: VoiceOverSession;
      try {
        session = await lease.opening;
      } catch (error) {
        const busy = hasCode(error, 'VOICEOVER_DESKTOP_BUSY');
        const cleanup = cleanupReceipt(
          error instanceof VoiceOverStartupError ? error.cleanup : undefined,
        );
        const requiresCleanup = hasCode(error, 'VOICEOVER_CLEANUP_REQUIRED');
        finish(lease, unavailable(), busy || requiresCleanup || cleanup.status === 'verified');
        if (requiresCleanup) {
          return cleanupRequired();
        }

        return {
          outcome: busy ? 'busy' : 'blocked',
          reason: 'The desktop could not open a VoiceOver session.',
        };
      }

      lease.session = session;
      if (session.signal.aborted || signal.aborted || stopping || lease.closing) {
        scheduleClose(lease);

        return { outcome: 'blocked', reason: 'The session closed during startup.' };
      }
      session.signal.addEventListener('abort', () => scheduleClose(lease), { once: true });
      lease.idleUntil = Date.now() + idleMs;

      return {
        outcome: 'opened',
        sessionView: true,
        phase: 'ready',
        sessionId: lease.id,
        url: target.href,
        capabilities: session.capabilities.filter(
          (kind) => kind === 'read' || kind === 'move' || kind === 'act' || kind === 'rotor',
        ),
        expiresAt: lease.expiresAt,
        idleExpiresAt: lease.idleUntil,
      };
    },

    async command(
      principal: string,
      { sessionId, commandId, command }: CommandRequest,
      signal: AbortSignal,
    ) {
      const lease = owned(principal, sessionId);
      if (!lease) {
        return { ...unavailable(), dispatch: 'not-sent' };
      }

      if (lease.closing || Date.now() >= Math.min(lease.idleUntil, lease.expiresAt)) {
        scheduleClose(lease);

        return { outcome: 'blocked', dispatch: 'not-sent', reason: 'The session is closing.' };
      }

      const { session } = lease;
      if (!session || (session.status().phase === 'busy' && !session.receipt(commandId))) {
        return { outcome: 'busy', dispatch: 'not-sent' };
      }

      if (!session.capabilities.includes(command.kind)) {
        return {
          outcome: 'blocked',
          dispatch: 'not-sent',
          reason: 'The worker does not support this command.',
        };
      }

      lease.idleUntil = Date.now() + idleMs;
      const replay = !!session.receipt(commandId);
      if (!replay) {
        lease.view.interrupt();
      }
      try {
        const reply = await session.run({ id: commandId, command }, { signal });
        if (signal.aborted || (reply.outcome === 'interrupted' && reply.dispatch === 'unknown')) {
          scheduleClose(lease);
        }

        const receipt = { sessionId, commandId, outcome: reply.outcome, dispatch: reply.dispatch };
        if ('actionStatus' in reply && reply.outcome === 'blocked') {
          return { ...receipt, reason: reply.message };
        }

        if ('actionStatus' in reply && reply.outcome === 'observed') {
          const phrase = reply.after?.phrase;
          const lastPhrase = phrase?.trim() && phrase !== reply.baseline?.phrase ? phrase : null;

          const observed = {
            ...receipt,
            action: reply.action,
            ...(reply.rotorOpen !== undefined && { rotorOpen: reply.rotorOpen }),
            cursorText: reply.after?.voiceOverCursor.trim() || null,
            lastPhrase,
            speech: lastPhrase,
            source: 'action-sample',
          };
          if (!replay && !lease.closing) {
            lease.view.observe(observed);
          }

          return observed;
        }

        const output = {
          ...receipt,
          ...(reply.outcome === 'blocked' && { reason: reply.reason }),
          speech: 'speech' in reply ? reply.speech : undefined,
          source: 'source' in reply ? reply.source : undefined,
          cursorText: 'cursorText' in reply ? reply.cursorText : undefined,
          lastPhrase: 'lastPhrase' in reply ? reply.lastPhrase : undefined,
          cursorProgress: 'cursorProgress' in reply ? reply.cursorProgress : undefined,
        };
        if (!replay && !lease.closing && reply.outcome === 'completed') {
          lease.view.observe(output);
        }

        return output;
      } catch {
        scheduleClose(lease);

        return { outcome: 'interrupted', dispatch: 'unknown' };
      }
    },

    async view(principal: string, id: string, signal: AbortSignal, enabled?: boolean) {
      const lease = owned(principal, id);
      if (!lease?.session) {
        const receipt = terminal(principal, id);
        const cleanup = 'cleanup' in receipt ? receipt.cleanup : undefined;

        return { phase: 'closed', watching: false, cleanup: cleanup?.status };
      }
      const closing = () => {
        if (lease.closing || Date.now() >= Math.min(lease.idleUntil, lease.expiresAt)) {
          scheduleClose(lease);

          return true;
        }

        return active !== lease || lease.session?.signal.aborted;
      };
      if (closing()) {
        return { phase: 'closing', watching: false };
      }
      const snapshot = await lease.view.read(lease.session, signal, enabled);

      return closing() ? { phase: 'closing', watching: false } : snapshot;
    },

    status(principal: string, id: string) {
      const lease = owned(principal, id);
      if (!lease) {
        return terminal(principal, id);
      }

      if (!lease.session && !lease.closing) {
        return { sessionId: id, phase: 'opening', expiresAt: lease.expiresAt };
      }

      return {
        sessionId: id,
        phase: lease.closing ? 'closing' : lease.session?.status().phase,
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
