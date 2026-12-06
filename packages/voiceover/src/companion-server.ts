import { randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { openCompanionSession } from './companion-client';
import { dirname, join } from 'node:path';
import {
  accessSchema,
  clientMessage,
  type CompanionMessage,
  type CompanionRequest,
  companionDiscoveryPath,
  protocolVersion,
  readCompanionMessages,
  sendCompanionMessage,
  type targetSchema,
} from './companion-protocol';
import { errorMessage, getVoiceOverLockStatus } from './desktop-lock';
import { checkVoiceOverPermissions, checkVoiceOverRunning } from './macos';
import { openLocalSession, VoiceOverCommandError, VoiceOverStartupError } from './voiceover';
import { vmMcpChallengePrefix } from './vm-mcp-challenge';
import { readVmMcpEnrollment } from './vm-mcp-enrollment';

type LocalSession = Awaited<ReturnType<typeof openLocalSession>>;
type Target = typeof targetSchema._output;
type Connection = {
  socket: Socket;
  token?: string;
  pairToken?: string;
  vmChallenge?: { text: string; fingerprint: string; expiresAt: number };
  handle?: LocalSession;
  commandKeys: Map<string, string>;
};
type Run = {
  owner: Connection;
  abort: AbortController;
  startup: Promise<LocalSession>;
};
type Report = (
  event:
    | { status: string; target?: string; active: boolean }
    | { approval: string }
    | { accessActive: boolean },
) => void;

const accessLifetimeMs = 30 * 60_000;
const maximumConnections = 16;
const maximumCalls = 32;
const vmProofLifetimeMs = 15_000;

async function publishSocket(path: string, appBundle: string) {
  const locator = companionDiscoveryPath(appBundle);
  const draft = `${locator}.${randomBytes(8).toString('hex')}`;
  await mkdir(dirname(locator), { recursive: true, mode: 0o700 });
  try {
    await writeFile(draft, path, { mode: 0o600, flag: 'wx' });
    await rename(draft, locator);
  } finally {
    await rm(draft, { force: true });
  }
}

export async function startCompanion(
  appBundle: string,
  report: Report,
  { readVmEnrollment = readVmMcpEnrollment } = {},
) {
  const initialLock = getVoiceOverLockStatus();
  const directory = await mkdtemp(join(tmpdir(), 'al-vo-'));
  const path = join(directory, 'host.sock');
  const connections = new Set<Connection>();
  let grant: string | undefined;
  let hostedGrant: string | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let current: Run | undefined;
  let closing = false;
  let approval: { id: string; owner: Connection; decide: (allow: boolean) => void } | undefined;
  const mcpGrants = new Map<
    string,
    { owner: Connection; expiry: NodeJS.Timeout; vmFingerprint?: string }
  >();
  let vmRevocationCheck: NodeJS.Timeout | undefined;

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
    report({ accessActive: grant !== undefined || mcpGrants.size > 0 });
  }

  async function expireMcp(owner: Connection, reason: string) {
    const token = owner.pairToken;
    if (!token) {
      return;
    }

    owner.pairToken = undefined;
    clearTimeout(mcpGrants.get(token)?.expiry);
    mcpGrants.delete(token);
    if (
      vmRevocationCheck &&
      !Array.from(mcpGrants.values()).some(({ vmFingerprint }) => vmFingerprint)
    ) {
      clearInterval(vmRevocationCheck);
      vmRevocationCheck = undefined;
    }
    owner.socket.end(() => owner.socket.destroy());
    reportAccess();
    if (current?.owner.token === token) {
      await stop(reason);
    }
  }

  function refreshVmEnrollment() {
    const enrolled = readVmEnrollment();
    for (const { owner, vmFingerprint } of mcpGrants.values()) {
      if (vmFingerprint && vmFingerprint !== enrolled?.fingerprint) {
        void expireMcp(owner, 'The VM MCP enrollment was revoked.').catch(() => {});
      }
    }

    return enrolled;
  }

  function issueMcpGrant(owner: Connection, vmFingerprint?: string) {
    const token = randomBytes(32).toString('hex');
    owner.pairToken = token;
    const expiry = setTimeout(() => {
      void expireMcp(owner, 'MCP access to the VoiceOver companion expired.').catch(() => {});
    }, accessLifetimeMs);
    expiry.unref();
    mcpGrants.set(token, { owner, expiry, vmFingerprint });
    if (vmFingerprint && !vmRevocationCheck) {
      vmRevocationCheck = setInterval(refreshVmEnrollment, 1000);
      vmRevocationCheck.unref();
    }
    reportAccess();

    return { socket: path, token };
  }

  async function pairMcp(owner: Connection, signal: AbortSignal) {
    if (approval || current || closing || owner.token || owner.pairToken) {
      throw new Error(
        'The VoiceOver companion is busy. Finish the current session or MCP approval first.',
      );
    }

    const id = randomBytes(12).toString('hex');
    const deadline = AbortSignal.timeout(30_000);
    const waiting = AbortSignal.any([signal, deadline]);
    waiting.throwIfAborted();
    let rejectApproval: (reason: unknown) => void = () => {};
    const decision = new Promise<boolean>((decide, reject) => {
      rejectApproval = reject;
      approval = { id, owner, decide };
    });
    const cancelApproval = () =>
      rejectApproval(
        deadline.aborted
          ? new Error('MCP approval expired. Retry and choose Allow MCP Access in the menu bar.')
          : waiting.reason,
      );
    waiting.addEventListener('abort', cancelApproval, { once: true });
    report({ approval: id });

    try {
      if (!(await decision)) {
        throw new Error('MCP access was declined in the VoiceOver companion.');
      }

      waiting.throwIfAborted();
      if (current || closing) {
        throw new Error('The VoiceOver companion is busy. Finish the current session and retry.');
      }

      return issueMcpGrant(owner);
    } finally {
      waiting.removeEventListener('abort', cancelApproval);
      approval = undefined;
      report({ approval: '' });
    }
  }

  function beginVmPairing(owner: Connection) {
    const enrolled = refreshVmEnrollment();
    if (!enrolled) {
      throw new Error('No VM MCP client key is enrolled in VoiceOver Companion.');
    }

    const text = `${vmMcpChallengePrefix} ${enrolled.fingerprint} ${randomBytes(32).toString('hex')}`;
    owner.vmChallenge = {
      text,
      fingerprint: enrolled.fingerprint,
      expiresAt: performance.now() + vmProofLifetimeMs,
    };

    return text;
  }

  function finishVmPairing(owner: Connection, signature: string) {
    const challenge = owner.vmChallenge;
    owner.vmChallenge = undefined;
    const enrolled = refreshVmEnrollment();
    if (
      !challenge ||
      performance.now() >= challenge.expiresAt ||
      !enrolled ||
      challenge.fingerprint !== enrolled.fingerprint ||
      !verify(null, Buffer.from(challenge.text), enrolled.key, Buffer.from(signature, 'hex'))
    ) {
      throw new Error('VoiceOver Companion rejected the VM MCP key proof.');
    }

    return issueMcpGrant(owner, enrolled.fingerprint);
  }

  async function open(owner: Connection, target: Target, signal: AbortSignal) {
    if (current || closing) {
      throw new Error('The VoiceOver companion is busy. Stop or close the active session.');
    }

    if (owner.handle) {
      throw new Error('Open a new connection for another VoiceOver session.');
    }

    const abort = new AbortController();
    const starting = AbortSignal.any([signal, abort.signal]);
    const startup = Promise.resolve().then(() =>
      openLocalSession('url' in target ? new URL(target.url) : target, starting),
    );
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
      snapshot(owner);
      handle.session.signal.addEventListener(
        'abort',
        () => {
          snapshot(owner);
          report({ status: 'Ending session…', target: label, active: true });
        },
        { once: true },
      );
      void handle.finished.then(
        (cleanup) => {
          snapshot(owner);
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

      return handle.session.capabilities;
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

  async function call(owner: Connection, request: CompanionRequest, signal: AbortSignal) {
    if (
      request.op === 'hello' ||
      request.op === 'pair-mcp' ||
      request.op === 'vm-mcp-challenge' ||
      request.op === 'pair-vm-mcp'
    ) {
      if (owner.token || owner.pairToken || approval?.owner === owner || closing) {
        throw new Error('Start a new connection to change VoiceOver companion access.');
      }

      if (request.version !== protocolVersion) {
        throw new Error(
          'The VoiceOver companion and SDK protocol versions differ. Update the app or SDK.',
        );
      }

      if (request.op === 'pair-mcp') {
        if (owner.vmChallenge) {
          throw new Error('Start a new connection to request menu approval.');
        }

        return await pairMcp(owner, signal);
      }

      if (request.op === 'vm-mcp-challenge') {
        if (owner.vmChallenge) {
          throw new Error('Start a new connection to request another VM MCP key challenge.');
        }

        return beginVmPairing(owner);
      }

      if (request.op === 'pair-vm-mcp') {
        return finishVmPairing(owner, request.signature);
      }

      if (mcpGrants.get(request.token)?.vmFingerprint) {
        refreshVmEnrollment();
      }
      const hasGrant = [grant, hostedGrant].some(
        (key) => key && timingSafeEqual(Buffer.from(request.token), Buffer.from(key)),
      );
      if (!hasGrant && !mcpGrants.has(request.token)) {
        throw new Error(
          'VoiceOver companion access expired or was revoked. Copy fresh SDK access.',
        );
      }

      owner.token = request.token;

      return null;
    }

    // The owner can still collect its terminal receipt after the app revokes access.
    if (owner.token && mcpGrants.get(owner.token)?.vmFingerprint) {
      refreshVmEnrollment();
    }
    const authorized =
      owner.token &&
      (owner.token === grant || owner.token === hostedGrant || mcpGrants.has(owner.token));
    if (!authorized && !(request.op === 'close' && owner.handle)) {
      throw new Error('VoiceOver companion access expired or was revoked. Copy fresh SDK access.');
    }

    switch (request.op) {
      case 'open':
        return await open(owner, request.target, signal);
      case 'permissions':
        return checkVoiceOverPermissions({ signal });
      case 'running':
        return checkVoiceOverRunning({ signal });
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
    let proofTimeout: NodeJS.Timeout | undefined;
    function closeUnauthenticated() {
      if (!owner.token && !owner.pairToken && approval?.owner !== owner) {
        socket.destroy();
      }
    }

    const handshake = setTimeout(() => {
      if (owner.vmChallenge) {
        proofTimeout = setTimeout(
          closeUnauthenticated,
          Math.max(0, owner.vmChallenge.expiresAt - performance.now()),
        );
      } else {
        closeUnauthenticated();
      }
    }, 5000);

    socket.once('close', () => {
      clearTimeout(handshake);
      clearTimeout(proofTimeout);
      connections.delete(owner);
      if (current?.owner === owner) {
        void stop('The SDK disconnected.').catch(() => {});
      }

      if (owner.pairToken) {
        void expireMcp(owner, 'The MCP client disconnected.').catch(() => {});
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
            if (
              (request.op === 'pair-mcp' ||
                request.op === 'vm-mcp-challenge' ||
                request.op === 'pair-vm-mcp') &&
              !owner.token &&
              !owner.pairToken &&
              approval?.owner !== owner
            ) {
              socket.end(() => socket.destroy());
            }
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
    await publishSocket(path, appBundle);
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
    const revoked = hostedGrant;
    hostedGrant = undefined;
    if (revoked && current?.owner.token === revoked) {
      await stop('AccessLint worker access was disconnected.');
    }
  }

  async function revoke() {
    approval?.decide(false);
    await Promise.all([
      revokeSdk(),
      revokeHosted(),
      ...Array.from(mcpGrants.values(), ({ owner }) => expireMcp(owner, 'MCP access was revoked.')),
    ]);
  }

  return {
    async openHosted(target: URL | { applicationId: string }, { signal }: { signal: AbortSignal }) {
      if (!(target instanceof URL)) {
        throw new Error('AccessLint workers can open Safari test URLs.');
      }
      hostedGrant ??= randomBytes(32).toString('hex');
      const handle = await openCompanionSession(
        { socket: path, token: hostedGrant },
        { url: target.href },
        signal,
      );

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
    decideMcp(id: string, allow: boolean) {
      if (approval?.id === id) {
        approval.decide(allow);
      }
    },
    revoke,
    stop: () => stop('Stopped from the VoiceOver companion.'),
    async shutdown() {
      closing = true;
      clearTimeout(expiry);
      clearInterval(vmRevocationCheck);
      approval?.decide(false);
      for (const grant of mcpGrants.values()) {
        clearTimeout(grant.expiry);
      }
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
