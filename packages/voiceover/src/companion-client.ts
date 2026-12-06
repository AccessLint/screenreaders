import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import type { z } from 'zod';
import {
  accessSchema,
  companionCommandSchema,
  companionDiscoveryPath,
  type CompanionMessage,
  type CompanionRequest,
  type CompanionSnapshot,
  directions,
  protocolVersion,
  readCompanionMessages,
  sendCompanionMessage,
  type targetSchema,
  vmMcpChallengeSchema,
} from './companion-protocol';
import { errorMessage, type VoiceOverCleanup } from './desktop-lock';
import {
  type PendingReceipt,
  type SessionCommand,
  type SessionReceipt,
  type VoiceOverApplicationSession,
  type VoiceOverCommand,
  VoiceOverCommandError,
  type VoiceOverCommandReceipt,
  type VoiceOverSession,
  VoiceOverStartupError,
  type VoiceOverWindow,
} from './voiceover';

type Access = z.infer<typeof accessSchema>;
type Reply = Extract<CompanionMessage, { id: number }>;
type Options = { signal?: AbortSignal };

class CompanionConnectionError extends Error {}

export function companionAccess(): Access | undefined {
  const configuration = process.env.ACCESSLINT_VOICEOVER_COMPANION;
  if (configuration === undefined) {
    return undefined;
  }

  try {
    return accessSchema.parse(JSON.parse(Buffer.from(configuration, 'base64url').toString('utf8')));
  } catch {
    throw new Error('Copy fresh SDK access from the VoiceOver companion menu.');
  }
}

class CompanionConnection {
  private nextId = 1;
  private closed?: Error;
  private ending = false;
  private failure?: Error;
  private readonly pending = new Map<
    number,
    { reply: (value: Reply) => void; reject: (error: Error) => void }
  >();
  snapshot?: CompanionSnapshot;
  readonly stop = new AbortController();
  readonly receipts = new Map<string, Extract<CompanionMessage, { command: unknown }>['command']>();

  constructor(private readonly socket: Socket) {
    readCompanionMessages(socket, (data) => {
      const message = data as CompanionMessage;
      if ('snapshot' in message) {
        this.snapshot = message.snapshot;
        if (message.snapshot.reason) {
          this.stop.abort(new Error(message.snapshot.reason));
        }
      } else if ('command' in message) {
        this.receipts.set(message.command.id, message.command);
      } else {
        this.pending.get(message.id)?.reply(message);
      }
    });

    socket.on('error', (error) => {
      this.failure = error;
    });
    socket.once('close', () => {
      this.closed = new CompanionConnectionError('The VoiceOver companion connection closed.', {
        cause: this.failure,
      });
      if (this.snapshot && !this.snapshot.status.cleanup) {
        this.snapshot.status = { phase: 'closing', expiresAt: this.snapshot.status.expiresAt };
      }
      this.stop.abort(this.closed);
      for (const call of this.pending.values()) {
        call.reject(this.closed);
      }
    });
  }

  end() {
    this.socket.destroy();
  }

  endAfterRequests() {
    this.ending = true;
    if (this.pending.size === 0) {
      this.end();
    }
  }

  async request(request: CompanionRequest, signal?: AbortSignal, waitForCancellation = true) {
    signal?.throwIfAborted();
    if (this.closed) {
      throw this.closed;
    }

    this.socket.ref();
    const id = this.nextId++;
    let rejectCall: (error: unknown) => void = () => {};
    const promise = new Promise<Reply>((reply, reject) => {
      rejectCall = reject;
      this.pending.set(id, { reply, reject });
    });
    const cancel = () => {
      sendCompanionMessage(this.socket, {
        cancel: id,
        reason: errorMessage(signal?.reason).slice(0, 4096),
      });
      if (!waitForCancellation) {
        rejectCall(signal?.reason);
      }
    };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      sendCompanionMessage(this.socket, { id, request });
      const result = await promise;
      if ('error' in result) {
        if (result.receipt) {
          throw new VoiceOverCommandError(result.receipt);
        }

        if (result.cleanup) {
          throw new VoiceOverStartupError(new Error(result.error), result.cleanup);
        }

        throw new Error(result.error);
      }

      return result;
    } finally {
      signal?.removeEventListener('abort', cancel);
      this.pending.delete(id);
      if (this.pending.size === 0) {
        if (this.ending) {
          this.end();
        } else {
          this.socket.unref();
        }
      }
    }
  }
}

async function connectSocket(path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(5000);
  const connecting = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const socket = new Socket();
  const connection = new CompanionConnection(socket);
  try {
    const connected = once(socket, 'connect', { signal: connecting });
    socket.connect(path);
    await connected;
  } catch (error) {
    connection.end();
    signal?.throwIfAborted();
    throw new Error('Could not connect to the VoiceOver companion. Open the app and try again.', {
      cause: error,
    });
  }

  return { connection, connecting };
}

async function connect(access: Access, signal?: AbortSignal) {
  const { connection, connecting } = await connectSocket(access.socket, signal);
  try {
    await connection.request(
      { op: 'hello', version: protocolVersion, token: access.token },
      connecting,
      false,
    );

    return connection;
  } catch (error) {
    connection.end();
    throw error;
  }
}

export async function pairVoiceOverCompanion(
  appBundle: string,
  {
    signal,
    proveVmKey,
  }: Options & { proveVmKey?: (challenge: string, signal: AbortSignal) => Promise<string> } = {},
) {
  let path: string;
  try {
    const locator = await readFile(companionDiscoveryPath(appBundle), { encoding: 'utf8', signal });
    path = accessSchema.shape.socket.parse(locator);
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error('Open VoiceOver Companion before requesting MCP access.', {
      cause: error,
    });
  }

  const { connection } = await connectSocket(path, signal);
  const deadline = AbortSignal.timeout(40_000);
  const approval = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    let request: CompanionRequest = { op: 'pair-mcp', version: protocolVersion };
    if (proveVmKey) {
      const challenge = await connection.request(
        { op: 'vm-mcp-challenge', version: protocolVersion },
        approval,
        false,
      );
      const signature = await proveVmKey(vmMcpChallengeSchema.parse(challenge.result), approval);
      request = { op: 'pair-vm-mcp', version: protocolVersion, signature };
    }

    const { result } = await connection.request(request, approval, false);
    const access = accessSchema.parse(result);
    if (access.socket !== path) {
      throw new Error('The VoiceOver companion returned access for a different socket.');
    }

    return {
      configuration: Buffer.from(JSON.stringify(access)).toString('base64url'),
      signal: connection.stop.signal,
      close: () => connection.end(),
    };
  } catch (error) {
    connection.end();
    throw error;
  }
}

export async function companionDiagnostic<T>(
  access: Access,
  op: 'permissions' | 'running',
  signal?: AbortSignal,
) {
  const connection = await connect(access, signal);
  try {
    return (await connection.request({ op }, signal, false)).result as T;
  } finally {
    connection.end();
  }
}

export async function openCompanionSession(
  access: Access,
  target: z.infer<typeof targetSchema>,
  signal?: AbortSignal,
) {
  const connection = await connect(access, signal);
  let capabilities: VoiceOverSession['capabilities'];
  try {
    const response = await connection.request({ op: 'open', target }, signal);
    capabilities = Object.freeze(response.result as VoiceOverSession['capabilities']);
    if (!connection.snapshot) {
      throw new Error('The VoiceOver companion did not report a session status.');
    }
  } catch (error) {
    connection.end();
    throw error;
  }

  let closing: Promise<VoiceOverCleanup> | undefined;

  function close(reason: string, retainDiagnostics = false) {
    closing ??= (async () => {
      try {
        if (connection.snapshot?.status.cleanup) {
          return structuredClone(connection.snapshot.status.cleanup);
        }

        const reply = await connection.request({
          op: 'close',
          reason: reason.slice(0, 4096),
          retainDiagnostics,
        });

        return reply.result as VoiceOverCleanup;
      } catch (error) {
        const cleanup = {
          status: 'unverified',
          browser: 'unverified',
          voiceover: 'unverified',
          reason: errorMessage(error),
        } as const;
        connection.snapshot = {
          status: { phase: 'closed', expiresAt: session.status().expiresAt, cleanup },
        };

        return cleanup;
      } finally {
        connection.endAfterRequests();
      }
    })();

    return closing;
  }

  function run(
    request: { id: string; command: VoiceOverCommand },
    options?: Options,
  ): Promise<VoiceOverCommandReceipt | PendingReceipt>;
  function run(
    request: { id: string; command: SessionCommand },
    options?: Options,
  ): Promise<SessionReceipt | PendingReceipt>;
  async function run(
    { id, command }: { id: string; command: SessionCommand },
    { signal }: Options = {},
  ) {
    if (typeof id !== 'string' || !id.trim() || id.length > 256) {
      return {
        outcome: 'blocked',
        dispatch: 'not-sent',
        reason: 'A command ID of 1 to 256 characters is required.',
      } as const;
    }

    const parsed = companionCommandSchema.safeParse(command);
    if (!parsed.success) {
      if (command?.kind === 'act' || command?.kind === 'observe') {
        return {
          outcome: 'blocked',
          dispatch: 'not-sent',
          reason: 'Provide a supported VoiceOver action or observation.',
        } as const;
      }

      throw new Error('Provide read or move with a supported VoiceOver direction.');
    }

    if (closing) {
      const recorded = connection.receipts.get(id);
      if (recorded?.key === JSON.stringify(parsed.data)) {
        return recorded.receipt.outcome === 'pending'
          ? ({ outcome: 'pending', dispatch: 'unknown' } as const)
          : structuredClone(recorded.receipt);
      }

      return {
        outcome: 'blocked',
        dispatch: 'not-sent',
        reason: recorded
          ? 'This command ID was used for a different command.'
          : 'The VoiceOver session is closing or closed.',
      } as const;
    }

    try {
      const initiallyAborted = signal?.aborted
        ? errorMessage(signal.reason).slice(0, 4096)
        : undefined;

      return (
        await connection.request(
          { op: 'run', id, command: parsed.data, initiallyAborted },
          initiallyAborted === undefined ? signal : undefined,
        )
      ).result as SessionReceipt | PendingReceipt;
    } catch (error) {
      if (error instanceof CompanionConnectionError) {
        return { outcome: 'interrupted', dispatch: 'unknown', reason: error.message } as const;
      }
      throw error;
    }
  }

  const session: VoiceOverSession | VoiceOverApplicationSession = {
    ...target,
    capabilities,
    signal: connection.stop.signal,
    async currentSpeech({ signal } = {}) {
      return (await connection.request({ op: 'read' }, signal)).result as string | null;
    },
    async move(direction, { signal } = {}) {
      if (!directions.includes(direction)) {
        throw new Error('Provide read or move with a supported VoiceOver direction.');
      }

      return (await connection.request({ op: 'move', direction }, signal)).result as string | null;
    },
    async window({ signal } = {}) {
      return (await connection.request({ op: 'window' }, signal)).result as VoiceOverWindow;
    },
    status() {
      const status = connection.snapshot?.status ?? { phase: 'closing', expiresAt: 0 };

      return structuredClone(status);
    },
    receipt(id) {
      return structuredClone(connection.receipts.get(id)?.receipt);
    },
    run,
    close: () => close('Closed by the caller.'),
  };

  return { session, close, lostFocus: () => connection.snapshot?.focusLost };
}
