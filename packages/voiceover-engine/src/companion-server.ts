import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  accessSchema,
  clientMessage,
  type CompanionMessage,
  type CompanionSessionRequest,
  protocolVersion,
  readCompanionMessages,
  sendCompanionMessage,
  targetSchema,
  errorMessage,
  VoiceOverCommandError,
  VoiceOverStartupError,
} from '@accesslint/voiceover-protocol';
import { getVoiceOverLockStatus } from './desktop-lock';
import { openLocalSession } from './voiceover';

type LocalSession = Awaited<ReturnType<typeof openLocalSession>>;
type Target = typeof targetSchema._output;
type SessionOwner = { handle?: LocalSession; token?: string; hosted?: true };
type Connection = SessionOwner & {
  socket: Socket;
  commandKeys: Map<string, string>;
};
type Run = {
  owner: SessionOwner;
  abort: AbortController;
  startup: Promise<LocalSession>;
};
type Report = (
  event: { status: string; target?: string; active: boolean } | { accessActive: boolean },
) => void;

const accessLifetimeMs = 30 * 60_000;
const maximumConnections = 16;
const maximumCalls = 32;

export async function startCompanion(report: Report) {
  const initialLock = getVoiceOverLockStatus();
  const directory = await mkdtemp(join(tmpdir(), 'al-vo-'));
  const path = join(directory, 'host.sock');
  const connections = new Set<Connection>();
  let grant: string | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let current: Run | undefined;
  let closing = false;

  function send(owner: Connection, message: CompanionMessage) {
    sendCompanionMessage(owner.socket, message);
  }

  function snapshot(owner: Connection) {
    const handle = owner.handle;
    if (!handle) {
      return;
    }

    const { signal } = handle.session;
    send(owner, {
      snapshot: {
        status: handle.session.status(),
        reason: signal.aborted ? errorMessage(signal.reason) : undefined,
        focusLost: handle.lostFocus(),
      },
    });
  }

  async function stop(reason: string) {
    const run = current;
    if (run) {
      run.abort.abort(new Error(reason));
      const handle = await run.startup.catch(() => undefined);
      await handle?.close(reason);
    }
  }

  function reportAccess() {
    report({ accessActive: grant !== undefined });
  }

  async function open(
    owner: SessionOwner,
    target: Target,
    signal: AbortSignal,
    notify?: () => void,
  ) {
    if (current || closing) {
      throw Object.assign(
        new Error('The VoiceOver companion is busy. Stop or close the active session.'),
        { code: 'VOICEOVER_DESKTOP_BUSY' },
      );
    }

    if (owner.handle) {
      throw new Error('Open a new connection for another VoiceOver session.');
    }

    const abort = new AbortController();
    const starting = AbortSignal.any([signal, abort.signal]);
    const startup = Promise.resolve().then(() => {
      if (starting.aborted) {
        const reason = errorMessage(starting.reason);
        throw new VoiceOverStartupError(starting.reason, {
          status: 'verified',
          voiceover: 'unchanged',
          browser: 'not-launched',
          reason,
        });
      }

      return openLocalSession('url' in target ? new URL(target.url) : target, starting);
    });
    const run = { owner, abort, startup };
    current = run;
    // Test URLs can include sensitive paths or query parameters.
    const label = 'url' in target ? 'Safari' : target.applicationId;
    report({
      status: 'Starting session…',
      target: label,
      active: true,
    });
    try {
      const handle = await startup;
      owner.handle = handle;
      notify?.();
      handle.session.signal.addEventListener(
        'abort',
        () => {
          notify?.();
          report({ status: 'Ending session…', target: label, active: true });
        },
        { once: true },
      );
      void handle.finished.then(
        (cleanup) => {
          notify?.();
          if (current === run) {
            current = undefined;
            report({
              status: cleanup.status === 'verified' ? 'Cleanup verified' : 'Cleanup unverified',
              active: false,
            });
          }
        },
        () => {
          current = undefined;
          report({ status: 'Cleanup unverified', active: false });
        },
      );

      if (starting.aborted) {
        const reason = errorMessage(starting.reason);
        throw new VoiceOverStartupError(new Error(reason), await handle.close(reason));
      }

      report({ status: 'Session active', target: label, active: true });

      return handle;
    } catch (error) {
      if (current === run) {
        current = undefined;
        report({
          status:
            error instanceof VoiceOverStartupError && error.cleanup.status === 'unverified'
              ? 'Cleanup unverified'
              : 'Session could not start',
          active: false,
        });
      }

      throw error;
    }
  }

  async function call(owner: Connection, request: CompanionSessionRequest, signal: AbortSignal) {
    if (request.op === 'hello') {
      if (owner.token || closing) {
        throw new Error('Start a new connection to change VoiceOver companion access.');
      }

      if (request.version !== protocolVersion) {
        throw new Error(
          'The VoiceOver companion and SDK protocol versions differ. Update the app or SDK.',
        );
      }

      const hasGrant = grant && timingSafeEqual(Buffer.from(request.token), Buffer.from(grant));
      if (!hasGrant) {
        throw new Error(
          'VoiceOver companion access expired or was revoked. Copy fresh SDK access.',
        );
      }

      owner.token = request.token;

      return null;
    }

    // The owner can still collect its terminal receipt after the app revokes access.
    const authorized = owner.token && owner.token === grant;
    if (!authorized && !(request.op === 'close' && owner.handle)) {
      throw new Error('VoiceOver companion access expired or was revoked. Copy fresh SDK access.');
    }

    if (request.op === 'open') {
      const handle = await open(owner, request.target, signal, () => snapshot(owner));

      return handle.session.capabilities;
    }

    const handle = owner.handle;
    if (!handle) {
      throw new Error('Open a VoiceOver session on this connection first.');
    }

    const { session } = handle;
    if (request.op === 'close') {
      return handle.close(request.reason, request.retainDiagnostics);
    }

    if (request.op === 'run') {
      const commandSignal =
        request.initiallyAborted === undefined
          ? signal
          : AbortSignal.abort(new Error(request.initiallyAborted));
      const run = session.run(request, { signal: commandSignal });
      const updateReceipt = () => {
        const receipt = session.receipt(request.id);
        if (receipt) {
          const key = owner.commandKeys.get(request.id) ?? JSON.stringify(request.command);
          owner.commandKeys.set(request.id, key);
          send(owner, { command: { id: request.id, key, receipt } });
        }
      };
      updateReceipt();
      snapshot(owner);
      try {
        return await run;
      } finally {
        updateReceipt();
      }
    }

    const result =
      request.op === 'window'
        ? session.window({ signal })
        : request.op === 'read'
          ? session.currentSpeech({ signal })
          : session.move(request.direction, { signal });
    snapshot(owner);

    return result;
  }

  const server = createServer((socket) => {
    socket.on('error', () => {});
    if (closing || connections.size >= maximumConnections) {
      socket.destroy();

      return;
    }

    const owner: Connection = { socket, commandKeys: new Map() };
    const calls = new Map<number, AbortController>();
    connections.add(owner);
    function closeUnauthenticated() {
      if (!owner.token) {
        socket.destroy();
      }
    }

    const handshake = setTimeout(closeUnauthenticated, 5000);

    socket.once('close', () => {
      clearTimeout(handshake);
      connections.delete(owner);
      if (current?.owner === owner) {
        void stop('The SDK disconnected.').catch(() => {});
      }

      for (const controller of calls.values()) {
        controller.abort(new Error('The SDK disconnected.'));
      }
    });

    readCompanionMessages(socket, (data) => {
      const { success, data: message } = clientMessage.safeParse(data);
      if (!success) {
        socket.destroy(new Error('Invalid VoiceOver companion request.'));

        return;
      }

      if ('cancel' in message) {
        calls.get(message.cancel)?.abort(new Error(message.reason));

        return;
      }

      const { id, request } = message;
      if (calls.has(id) || calls.size >= maximumCalls) {
        socket.destroy(new Error('Too many concurrent VoiceOver companion requests.'));

        return;
      }

      const abort = new AbortController();
      calls.set(id, abort);
      void call(owner, request, abort.signal)
        .then(
          (result) => {
            snapshot(owner);
            send(owner, { id, result });
          },
          (error: unknown) => {
            snapshot(owner);
            send(owner, {
              id,
              error:
                error instanceof VoiceOverStartupError
                  ? errorMessage(error.cause)
                  : errorMessage(error),
              ...(error instanceof VoiceOverStartupError && { cleanup: error.cleanup }),
              ...(error instanceof VoiceOverCommandError && { receipt: error.receipt }),
            });
          },
        )
        .finally(() => calls.delete(id));
    });
  });

  try {
    accessSchema.shape.socket.parse(path);
    server.listen(path);
    await once(server, 'listening');
    await chmod(path, 0o600);
  } catch (error) {
    server.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }

  report({
    status:
      initialLock.state === 'free'
        ? 'Ready'
        : (initialLock.detail ?? `Desktop lock: ${initialLock.state}`),
    active: false,
  });

  function revokeSdk() {
    const revoked = grant;
    grant = undefined;
    clearTimeout(expiry);
    reportAccess();
    if (revoked && current?.owner.token === revoked) {
      return stop('VoiceOver companion access was revoked.');
    }
  }

  async function revokeHosted() {
    if (current?.owner.hosted) {
      await stop('AccessLint worker access was disconnected.');
    }
  }

  async function revoke() {
    await Promise.all([revokeSdk(), revokeHosted()]);
  }

  return {
    async openHosted(target: URL | { applicationId: string }, { signal }: { signal: AbortSignal }) {
      if (!(target instanceof URL)) {
        throw new Error('AccessLint workers can open Safari test URLs.');
      }
      const handle = await open({ hosted: true }, targetSchema.parse({ url: target.href }), signal);

      return handle.session;
    },
    revokeHosted,
    authorize() {
      if (!grant) {
        grant = randomBytes(32).toString('hex');
        expiry = setTimeout(() => void revokeSdk()?.catch(() => {}), accessLifetimeMs);
        expiry.unref();
        reportAccess();
      }

      return Buffer.from(JSON.stringify({ socket: path, token: grant })).toString('base64url');
    },
    revoke,
    stop: () => stop('Stopped from the VoiceOver companion.'),
    async shutdown() {
      closing = true;
      clearTimeout(expiry);
      try {
        await stop('The VoiceOver companion is quitting.');
      } finally {
        for (const { socket } of connections) {
          socket.end(() => socket.destroy());
        }
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
