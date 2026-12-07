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

export { embeddedSettings };

const application = 'https://app.accesslint.com';
const pairingLifetime = 10 * 60_000;
const stateSchema = z.strictObject({
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.number().finite(),
  approved: z.boolean(),
});
type State = z.infer<typeof stateSchema>;
type Event = { connectedStatus: string; pairingCode?: string; connected?: boolean };

interface Options {
  stateFile: string;
  open: Parameters<typeof startEmbeddedGateway>[3];
  report: (event: Event) => void;
  fetcher?: typeof fetch;
  origin?: string;
  settings: NonNullable<ReturnType<typeof embeddedSettings>>;
  startGateway?: typeof startEmbeddedGateway;
}

export function createConnectedWorker({
  stateFile,
  open,
  report,
  fetcher = fetch,
  origin = application,
  settings,
  startGateway = startEmbeddedGateway,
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

  function post(action: 'embedded' | 'revoke', secret: string, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(6_000);

    return fetcher(`${origin}/api/v1/voiceover_worker/${action}`, {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
  }

  async function confirmApproval(value: State) {
    if (!value.approved) {
      await save({ ...value, approved: true });
      value.approved = true;
    }
  }

  async function serveEmbedded(value: State, signal: AbortSignal) {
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
          const response = await post('embedded', value.secret, signal);
          if (response.status === 401) {
            await closeGateway();
            if (value.approved) {
              await rm(stateFile, { force: true });
              state = undefined;
              report({ connectedStatus: 'Disconnected from AccessLint.', connected: false });

              return;
            }
          } else if (response.status === 409) {
            await closeGateway();
            report({
              connectedStatus: 'Waiting for AccessLint to enable hosted MCP for this Mac.',
              connected: value.approved,
            });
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
            stopGateway ??= await startGateway(settings, enrollment, dirname(stateFile), open);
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
    run = serveEmbedded(value, active.signal).catch(() => {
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
          await post('revoke', secret).catch(() => undefined);
        }
        report({ connectedStatus: 'Disconnected from AccessLint.', connected: false });
      }),
    shutdown: () => serial(stop),
  };
}
