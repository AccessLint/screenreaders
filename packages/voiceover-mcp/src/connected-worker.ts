import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod/v4';
import {
  embeddedRegistration,
  embeddedSettings,
  startEmbeddedGateway,
} from './embedded-gateway.ts';
import { hostedCommand } from './gateway-handler.ts';
import { createVoiceOverSessions } from './voiceover-sessions.ts';

const application = 'https://app.accesslint.com';
const pairingLifetime = 10 * 60_000;
const session = z.strictObject({ sessionId: z.uuid() });
const request = z.discriminatedUnion('kind', [
  z.object({
    id: z.uuid(),
    kind: z.literal('open'),
    arguments: z.strictObject({
      url: z.url({ protocol: /^https?$/ }).refine((value) => {
        const url = new URL(value);

        return !url.username && !url.password;
      }),
    }),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal('command'),
    arguments: session.extend({ commandId: z.string().min(1).max(256), command: hostedCommand }),
  }),
  z.object({ id: z.uuid(), kind: z.literal('close'), arguments: session }),
  z.object({ id: z.uuid(), kind: z.literal('status'), arguments: session }),
]);
const pollReply = z.strictObject({
  operation: request.optional(),
  unavailable: z.literal(true).optional(),
  waited: z.literal(true).optional(),
  recovery_required: z.literal(true).optional(),
});
const stateSchema = z.strictObject({
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.number().finite(),
  approved: z.boolean(),
});
type State = z.infer<typeof stateSchema>;
type Receipt = { id: string; result: Record<string, unknown> };
type Sessions = ReturnType<typeof createVoiceOverSessions>;
type Event = { connectedStatus: string; pairingCode?: string; connected?: boolean };

interface Options {
  stateFile: string;
  open: Parameters<typeof createVoiceOverSessions>[0];
  report: (event: Event) => void;
  fetcher?: typeof fetch;
  origin?: string;
  embedded?: ReturnType<typeof embeddedSettings>;
}

export function createConnectedWorker({
  stateFile,
  open,
  report,
  fetcher = fetch,
  origin = application,
  embedded = embeddedSettings(process.env),
}: Options) {
  let state: State | undefined;
  let controller: AbortController | undefined;
  let run: Promise<void> | undefined;
  let operations: Promise<void> = Promise.resolve();

  function serial(task: () => Promise<void>) {
    const next = operations.then(task);
    operations = next.catch(() => {
      report({ connectedStatus: 'Could not update this Mac’s connection.' });
    });

    return operations;
  }

  async function save(value: State) {
    await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 });
    const next = `${stateFile}.${randomUUID()}`;
    try {
      await writeFile(next, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      await rename(next, stateFile);
    } finally {
      await rm(next, { force: true });
    }
  }

  function post(action: string, secret: string, data: unknown, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(action === 'poll' ? 12_000 : 6_000);

    return fetcher(`${origin}/api/v1/voiceover_worker/${action}`, {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  }

  async function act(sessions: Sessions, operation: z.infer<typeof request>, signal: AbortSignal) {
    const scoped = AbortSignal.any([
      signal,
      AbortSignal.timeout(operation.kind === 'open' ? 120_000 : 16_000),
    ]);
    switch (operation.kind) {
      case 'open':
        return sessions.open(operation.arguments, { signal: scoped, sessionId: operation.id });
      case 'command':
        return sessions.command(operation.arguments, { signal: scoped });
      case 'status':
        return sessions.status(operation.arguments.sessionId);
      case 'close':
        return sessions.close(operation.arguments.sessionId, scoped);
    }
  }

  async function poll(value: State, signal: AbortSignal) {
    const connectionId = randomUUID();
    let sessions = createVoiceOverSessions(open);
    let receipt: Receipt | undefined;
    let sessionId: string | undefined;
    let inFlight: Promise<void> | undefined;
    let operationAbort: AbortController | undefined;
    let failures = 0;
    let paused = false;

    try {
      while (!signal.aborted) {
        if (!value.approved && value.expiresAt <= Date.now()) {
          await rm(stateFile, { force: true });
          state = undefined;
          report({
            connectedStatus: 'Pairing code expired. Choose Connect a Mac for a new code.',
            connected: false,
          });

          return;
        }

        let waited = false;
        try {
          const status = sessionId && !inFlight ? sessions.status(sessionId) : undefined;
          const completion =
            status && 'cleanup' in status && status.cleanup
              ? { sessionId, cleanup: status.cleanup }
              : undefined;
          const sent = receipt;
          const response = await post(
            'poll',
            value.secret,
            {
              connection_id: connectionId,
              receipt: sent,
              completion,
              wait: value.approved && !inFlight && !sent && !completion,
            },
            signal,
          );
          if (response.status === 401) {
            if (value.approved) {
              await rm(stateFile, { force: true });
              state = undefined;
              report({ connectedStatus: 'Disconnected from AccessLint.', connected: false });

              return;
            }
          } else if (response.ok) {
            const reply = pollReply.parse(await response.json());
            waited = reply.waited === true;
            failures = 0;

            if (reply.unavailable) {
              await delay(3_000, undefined, { signal });
              continue;
            }

            if (receipt === sent) {
              receipt = undefined;
            }

            if (reply.recovery_required) {
              operationAbort?.abort();
              await sessions.shutdown();
              paused = true;
              report({
                connectedStatus:
                  'Check this desktop if recovery persists, then disconnect and pair again.',
                connected: true,
              });
              await delay(3_000, undefined, { signal });
              continue;
            }

            if (paused) {
              sessions = createVoiceOverSessions(open);
              paused = false;
            }

            if (completion?.cleanup.status === 'verified') {
              sessionId = undefined;
            }

            await confirmApproval(value);
            report({ connectedStatus: 'Connected to AccessLint.', connected: true });

            if (reply.operation && !inFlight) {
              const operation = reply.operation;
              const abort = new AbortController();
              operationAbort = abort;
              inFlight = act(sessions, operation, AbortSignal.any([signal, abort.signal]))
                .then((result) => {
                  if (
                    operation.kind === 'open' &&
                    'outcome' in result &&
                    result.outcome === 'opened'
                  ) {
                    sessionId = operation.id;
                  }
                  receipt = { id: operation.id, result };
                })
                .catch(async () => {
                  await sessions.shutdown();
                  receipt = {
                    id: operation.id,
                    result: { outcome: 'interrupted', cleanup: { status: 'unverified' } },
                  };
                })
                .finally(() => {
                  inFlight = undefined;
                  operationAbort = undefined;
                });
              continue;
            }
          } else {
            throw new Error('AccessLint is unavailable.');
          }
        } catch {
          signal.throwIfAborted();
          failures += 1;
          if (failures === 2) {
            operationAbort?.abort();
            await sessions.shutdown();
            paused = true;
            report({
              connectedStatus: 'Connection interrupted. Waiting for AccessLint.',
              connected: value.approved,
            });
          }
        }

        const interval = waited ? 200 : sessionId || inFlight ? 1_000 : 3_000;
        const check = delay(interval, undefined, { signal });
        await (inFlight ? Promise.race([inFlight, check]) : check);
      }
    } finally {
      operationAbort?.abort();
      await sessions.shutdown();
      await inFlight;
    }
  }

  async function confirmApproval(value: State) {
    if (!value.approved) {
      await save({ ...value, approved: true });
      value.approved = true;
    }
  }

  async function serveEmbedded(
    settings: NonNullable<typeof embedded>,
    value: State,
    signal: AbortSignal,
  ) {
    let stopGateway: (() => Promise<void>) | undefined;
    let binding: string | undefined;
    let failures = 0;

    async function closeGateway() {
      const stop = stopGateway;
      stopGateway = undefined;
      await stop?.();
    }

    try {
      while (!signal.aborted) {
        if (!value.approved && value.expiresAt <= Date.now()) {
          await rm(stateFile, { force: true });
          state = undefined;
          report({
            connectedStatus: 'Pairing code expired. Choose Connect a Mac for a new code.',
            connected: false,
          });

          return;
        }

        try {
          const response = await post('embedded', value.secret, {}, signal);
          if (response.status === 401) {
            await closeGateway();
            if (value.approved) {
              await rm(stateFile, { force: true });
              state = undefined;
              report({ connectedStatus: 'Disconnected from AccessLint.', connected: false });

              return;
            }
          } else {
            if (!response.ok) {
              throw new Error('AccessLint rejected the registration.');
            }
            const enrollment = embeddedRegistration.parse(await response.json());
            const current = JSON.stringify(enrollment);
            if (binding !== current) {
              await closeGateway();
            }
            signal.throwIfAborted();
            stopGateway ??= await startEmbeddedGateway(
              settings,
              enrollment,
              dirname(stateFile),
              open,
            );
            binding = current;
            failures = 0;
            await confirmApproval(value);
            report({ connectedStatus: 'Connected to AccessLint over MCP.', connected: true });
          }
        } catch {
          signal.throwIfAborted();
          failures += 1;
          if (failures < 2) {
            await delay(1_000, undefined, { signal });
            continue;
          }

          await closeGateway();
          report({
            connectedStatus: 'Connection interrupted. Waiting for AccessLint.',
            connected: value.approved,
          });
        }

        await delay(3000, undefined, { signal });
      }
    } finally {
      await closeGateway();
    }
  }

  function start(value: State) {
    const active = new AbortController();
    state = value;
    controller = active;
    const connection = embedded
      ? serveEmbedded(embedded, value, active.signal)
      : poll(value, active.signal);
    run = connection.catch(() => {
      if (!active.signal.aborted) {
        report({ connectedStatus: 'Could not contact AccessLint.', connected: value.approved });
      }
    });
  }

  async function stop() {
    controller?.abort();
    await run;
    run = undefined;
  }

  return {
    load: () =>
      serial(async () => {
        const file = await lstat(stateFile).catch(() => undefined);
        if (!file?.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o077) !== 0) {
          return;
        }

        const stored = stateSchema.parse(JSON.parse(await readFile(stateFile, 'utf8')));
        if (stored.approved) {
          report({ connectedStatus: 'Reconnecting to AccessLint…', connected: true });
        }
        start(stored);
      }),
    pair: () =>
      serial(async () => {
        if (state?.approved) {
          return;
        }

        if (state && state.expiresAt > Date.now()) {
          report({
            connectedStatus: 'Pairing code copied. Approve it in AccessLint within 10 minutes.',
            pairingCode: createHash('sha256').update(state.secret).digest('base64url'),
          });

          return;
        }
        await stop();
        const value = {
          secret: randomBytes(32).toString('base64url'),
          expiresAt: Date.now() + pairingLifetime,
          approved: false,
        };
        await save(value);
        report({
          connectedStatus: 'Pairing code copied. Approve it in AccessLint within 10 minutes.',
          pairingCode: createHash('sha256').update(value.secret).digest('base64url'),
        });
        start(value);
      }),
    disconnect: () =>
      serial(async () => {
        await stop();
        const secret = state?.secret;
        state = undefined;
        await rm(stateFile, { force: true });
        if (secret) {
          await post('revoke', secret, {}).catch(() => undefined);
        }
        report({ connectedStatus: 'Disconnected from AccessLint.', connected: false });
      }),
    shutdown: () => serial(stop),
  };
}
