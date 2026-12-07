import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { GatewayConfig } from './gateway-config.ts';

type Output = Record<string, unknown>;
type Call = (
  tool: string,
  args: Output,
  options?: { signal?: AbortSignal; timeout?: number },
) => Promise<Output>;
export type GuestConnection = { call: Call; disconnect: () => Promise<void> };

type Lease<Guest> = {
  id: string;
  principal: string;
  guest: Guest;
  marker: string;
  expiresAt: number;
  idleUntil: number;
  opening: Promise<Output>;
  connection?: GuestConnection;
  remoteId?: string;
  closing?: Promise<void>;
  busy: boolean;
};
const idleMs = 45_000;
const lifetimeMs = 5 * 60_000;
const receiptLimit = 256;

function unavailable() {
  return { outcome: 'missing' };
}

function cleanupReceipt(output: Output) {
  if (output.phase !== 'closed' || !output.cleanup || typeof output.cleanup !== 'object') {
    return undefined;
  }

  const cleanup = output.cleanup as Output;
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

export function createGatewayLeases<Guest extends { id: string }>(
  config: Pick<GatewayConfig, 'stateDirectory' | 'testUrls'> & { guests: Guest[] },
  connect: (guest: Guest) => Promise<GuestConnection>,
) {
  mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 });
  const state = lstatSync(config.stateDirectory);
  if (!state.isDirectory() || state.uid !== process.getuid?.() || state.mode & 0o077) {
    throw new Error('The gateway state directory must be private and owned by its service user.');
  }

  const permitted = new Set(config.testUrls);
  const active = new Map<string, Lease<Guest>>();
  const completed = new Map<string, { principal: string; receipt: Output }>();
  let stopping = false;

  function finish(lease: Lease<Guest>, receipt: Output, reusable: boolean) {
    active.delete(lease.id);
    completed.set(lease.id, { principal: lease.principal, receipt });
    if (completed.size > receiptLimit) {
      const oldest = completed.keys().next().value;
      if (oldest !== undefined) {
        completed.delete(oldest);
      }
    }

    if (reusable) {
      try {
        unlinkSync(lease.marker);
      } catch {
        console.error(`Could not release the state marker for guest "${lease.guest.id}".`);
      }
    } else {
      console.error(`VoiceOver guest "${lease.guest.id}" needs cleanup verification before reuse.`);
    }
  }

  async function disconnect(lease: Lease<Guest>) {
    await lease.connection?.disconnect().catch(() => {
      console.error(`Could not close the MCP connection to guest "${lease.guest.id}".`);
    });
  }

  function close(lease: Lease<Guest>) {
    lease.closing ??= (async () => {
      await lease.opening;
      if (!active.has(lease.id)) {
        return;
      }

      let cleanup: ReturnType<typeof cleanupReceipt>;
      if (lease.remoteId && lease.connection) {
        const target = { sessionId: lease.remoteId };
        const deadline = AbortSignal.timeout(35_000);
        try {
          let receipt = await lease.connection.call('voiceover_session_close', target, {
            signal: deadline,
          });
          while (receipt.phase !== 'closed') {
            await delay(750, undefined, { signal: deadline });
            receipt = await lease.connection.call('voiceover_session_status', target, {
              signal: deadline,
            });
          }
          cleanup = cleanupReceipt(receipt);
        } catch {
          // The marker remains when the guest cannot confirm cleanup.
        }
      }

      await disconnect(lease);
      finish(
        lease,
        { sessionId: lease.id, phase: 'closed', cleanup: cleanup ?? { status: 'unverified' } },
        cleanup?.status === 'verified',
      );
    })();

    return lease.closing;
  }

  function scheduleClose(lease: Lease<Guest>) {
    void close(lease).catch(() => {
      console.error(`Could not finish closing VoiceOver guest "${lease.guest.id}".`);
    });
  }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const lease of active.values()) {
      if (lease.remoteId && (now >= lease.idleUntil || now >= lease.expiresAt)) {
        scheduleClose(lease);
      }
    }
  }, 1000);
  sweep.unref();

  function allocate(principal: string) {
    const id = randomUUID();
    for (const guest of config.guests) {
      const marker = join(config.stateDirectory, `${guest.id}.lease`);
      try {
        writeFileSync(marker, `${id}\n`, { flag: 'wx', mode: 0o600, flush: true });
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
          continue;
        }

        throw error;
      }

      const now = Date.now();
      const lease: Lease<Guest> = {
        id,
        principal,
        guest,
        marker,
        expiresAt: now + lifetimeMs,
        idleUntil: now + idleMs,
        opening: Promise.resolve({}),
        busy: false,
      };
      active.set(id, lease);

      return lease;
    }
  }

  function owned(principal: string, id: string) {
    const lease = active.get(id);

    return lease?.principal === principal ? lease : undefined;
  }

  function terminal(principal: string, id: string) {
    const entry = completed.get(id);

    return entry?.principal === principal ? entry.receipt : unavailable();
  }

  return {
    async open(principal: string, input: string, signal: AbortSignal) {
      const url = URL.parse(input);
      if (!url || !permitted.has(url.href)) {
        return { outcome: 'blocked', reason: 'The test URL is outside the gateway allowlist.' };
      }

      if (stopping || signal.aborted) {
        return { outcome: 'blocked', reason: 'The gateway cannot start this session.' };
      }

      const lease = allocate(principal);
      if (!lease) {
        return { outcome: 'busy', reason: 'No VoiceOver guest is available.' };
      }

      lease.opening = (async () => {
        let dispatched = false;
        try {
          lease.connection = await connect(lease.guest);
          if (signal.aborted || stopping) {
            throw new Error('Session cancelled before dispatch.');
          }
          dispatched = true;
          // Keep listening for the remote session ID if the HTTP client disconnects.
          const reply = await lease.connection.call(
            'voiceover_session_open',
            { url: url.href },
            { timeout: 120_000 },
          );
          if (reply.outcome === 'opened' && typeof reply.sessionId === 'string') {
            lease.remoteId = reply.sessionId;
            lease.idleUntil = Date.now() + idleMs;

            return {
              outcome: 'opened',
              phase: 'ready',
              sessionId: lease.id,
              url: url.href,
              capabilities: ['read', 'move'],
              expiresAt: lease.expiresAt,
              idleExpiresAt: lease.idleUntil,
            };
          }

          const busy = reply.outcome === 'busy';
          await disconnect(lease);
          finish(
            lease,
            { outcome: 'missing' },
            busy || cleanupReceipt(reply)?.status === 'verified',
          );

          return {
            outcome: busy ? 'busy' : 'blocked',
            reason: 'The guest could not open a VoiceOver session.',
          };
        } catch {
          await disconnect(lease);
          finish(lease, { outcome: 'missing' }, !dispatched);

          return { outcome: 'blocked', reason: 'The guest could not open a VoiceOver session.' };
        }
      })();
      const output = await lease.opening;
      if (lease.remoteId && (signal.aborted || stopping)) {
        scheduleClose(lease);
      }

      return output;
    },

    async command(principal: string, sessionId: string, args: Output, signal: AbortSignal) {
      const lease = owned(principal, sessionId);
      if (!lease?.remoteId || !lease.connection) {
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
        const reply = await lease.connection.call(
          'voiceover_session_command',
          { ...args, sessionId: lease.remoteId },
          { signal },
        );
        if (signal.aborted || (reply.outcome === 'interrupted' && reply.dispatch === 'unknown')) {
          scheduleClose(lease);
        }

        return {
          sessionId,
          commandId: args.commandId,
          outcome: reply.outcome,
          dispatch: reply.dispatch,
          speech: reply.speech,
          source: reply.source,
          cursorProgress: reply.cursorProgress,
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
      await Promise.allSettled(Array.from(active.values(), close));
    },
  };
}
