import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';

const identity = z.string().min(1).max(256);
const commandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('read') }),
  z.strictObject({
    kind: z.literal('move'),
    direction: z.enum(['forward', 'backward', 'in', 'out']),
  }),
]);
type Command = z.infer<typeof commandSchema>;

const codexMetadata = z.object({
  sessionId: identity,
  'x-codex-turn-metadata': z.object({ turn_id: identity }),
});
export type Turn = { sessionId: string; turnId: string };

export function getTurn(metadata: unknown): Turn | undefined {
  const value = codexMetadata.safeParse(metadata);

  return value.success
    ? { sessionId: value.data.sessionId, turnId: value.data['x-codex-turn-metadata'].turn_id }
    : undefined;
}

export function result(output: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(output) }],
    structuredContent: output,
  };
}

// The preview consumes a separately packed Node package. This is the subset of its public contract it uses.
type Cleanup = { status: 'verified' | 'unverified'; reason: string };
type PackageSession = {
  url: string;
  capabilities: readonly Command['kind'][];
  status(): {
    phase: 'ready' | 'busy' | 'closing' | 'closed';
    expiresAt: number;
    idleExpiresAt?: number;
    cleanup?: Cleanup;
  };
  receipt(id: string): { outcome: string } | undefined;
  run(
    request: { id: string; command: Command },
    options: { signal?: AbortSignal },
  ): Promise<{ outcome: string; dispatch: string }>;
  close(): Promise<Cleanup>;
};
type Open = (url: string, options: { signal: AbortSignal }) => Promise<PackageSession>;

export function loadVoiceover(directory?: string): Open {
  if (directory !== undefined && !isAbsolute(directory)) {
    throw new Error(
      'ACCESSLINT_VOICEOVER_PACKAGE must be an absolute path to the installed @accesslint/voiceover package.',
    );
  }
  const pkg = createRequire(__filename)(directory ?? '@accesslint/voiceover') as {
    openVoiceOver?: Open;
  };
  if (typeof pkg.openVoiceOver !== 'function') {
    throw new Error('The installed @accesslint/voiceover package does not export openVoiceOver.');
  }

  return pkg.openVoiceOver;
}

type Lease = {
  id: string;
  controller: AbortController;
  owner?: Turn;
  commandTurn?: Turn;
  commandInFlight?: boolean;
  opening: Promise<void>;
  session?: PackageSession;
  close?: Promise<void>;
  cleanup?: Cleanup;
  failure?: string;
  desktopBusy?: boolean;
};

function matches(left: Turn | undefined, right: Turn) {
  return left?.sessionId === right.sessionId && left.turnId === right.turnId;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function registerSessionTools(server: McpServer, open: Open) {
  let current: Lease | undefined;
  let previous: Lease | undefined;
  let shutdownTask: Promise<void> | undefined;
  const uncertainCommands = new Map<string, string>();

  function status(lease: Lease) {
    const sdk = lease.session?.status();
    const cleanup = lease.cleanup ?? sdk?.cleanup;
    const phase =
      lease.close && !cleanup && lease.failure === undefined
        ? 'closing'
        : (sdk?.phase ?? (lease.failure !== undefined || cleanup ? 'closed' : 'opening'));

    return {
      sessionId: lease.id,
      phase,
      url: lease.session?.url,
      capabilities: lease.session?.capabilities,
      expiresAt: sdk?.expiresAt,
      idleExpiresAt: phase === 'ready' ? sdk?.idleExpiresAt : undefined,
      cleanup,
      reason: lease.failure,
    };
  }

  function close(lease: Lease) {
    if (!lease.close) {
      lease.controller.abort(new Error('The MCP Voiceover session is closing.'));
      lease.close = lease.opening
        .then(async () => {
          if (lease.session) {
            lease.cleanup = await lease.session.close();
          }
        })
        .catch((error) => {
          lease.cleanup = { status: 'unverified', reason: message(error) };
        });
    }

    return lease.close;
  }

  function find(id?: string) {
    if (!id || id === current?.id) {
      return current;
    }

    if (id === previous?.id) {
      return previous;
    }

    return undefined;
  }

  server.registerTool(
    'voiceover_session_open',
    {
      description:
        'Open a developer-authorized HTTP or HTTPS test URL in an owned Safari Voiceover session.',
      inputSchema: z.strictObject({ url: z.string().min(1) }),
      annotations: { openWorldHint: true },
    },
    async ({ url }, ctx) => {
      if (shutdownTask) {
        return result({ outcome: 'blocked', reason: 'The MCP connection is closing.' });
      }

      if (current && (status(current).phase !== 'closed' || current.commandInFlight)) {
        return result({ outcome: 'busy', ...status(current) });
      }

      if (uncertainCommands.size >= 256) {
        return result({
          outcome: 'blocked',
          reason: 'This connection has reached its uncertain command limit.',
        });
      }

      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, ctx.mcpReq.signal]);
      const lease: Lease = {
        id: randomUUID(),
        controller,
        owner: getTurn(ctx.mcpReq._meta),
        opening: Promise.resolve(),
      };
      previous = current;
      current = lease;
      lease.opening = Promise.resolve()
        .then(async () => {
          signal.throwIfAborted();
          lease.session = await open(url, { signal });
        })
        .catch((error: unknown) => {
          lease.failure = message(error);
          lease.desktopBusy =
            error instanceof Error && 'code' in error && error.code === 'VOICEOVER_DESKTOP_BUSY';
          if (error instanceof Error && 'cleanup' in error) {
            lease.cleanup = error.cleanup as Cleanup;
          }
        });
      await lease.opening;
      if (signal.aborted) {
        await close(lease);
      }

      if (!lease.session || signal.aborted) {
        return result({ outcome: lease.desktopBusy ? 'busy' : 'blocked', ...status(lease) });
      }

      return result({ outcome: 'opened', ...status(lease) });
    },
  );

  server.registerTool(
    'voiceover_session_command',
    {
      description:
        'Read current speech or move the Voiceover cursor. Reuse a command ID to recover its receipt.',
      inputSchema: z.strictObject({
        sessionId: identity,
        commandId: identity,
        command: commandSchema,
      }),
      annotations: { openWorldHint: false },
    },
    async ({ sessionId, commandId, command }, ctx) => {
      const lease = find(sessionId);
      if (!lease?.session) {
        return result({ outcome: 'missing', dispatch: 'not-sent' });
      }
      const session = lease.session;
      const replay = session.receipt(commandId);
      const phase = status(lease).phase;
      const uncertainSession = uncertainCommands.get(commandId);
      if (uncertainSession && uncertainSession !== sessionId) {
        return result({
          outcome: 'blocked',
          dispatch: 'not-sent',
          reason: 'This command might have reached Voiceover in an earlier session.',
        });
      }

      if (!replay && (lease !== current || phase === 'closing' || phase === 'closed')) {
        return result({
          outcome: 'blocked',
          dispatch: 'not-sent',
          reason: 'The Voiceover session is closing or closed.',
        });
      }

      if (!replay && (phase === 'busy' || lease.commandInFlight)) {
        return result({ outcome: 'busy', dispatch: 'not-sent' });
      }

      if (!replay) {
        lease.commandTurn = getTurn(ctx.mcpReq._meta);
        lease.commandInFlight = true;
      }
      try {
        const receipt = await session.run(
          { id: commandId, command },
          { signal: ctx.mcpReq.signal },
        );
        if (
          receipt.outcome !== 'completed' &&
          receipt.outcome !== 'pending' &&
          receipt.dispatch !== 'not-sent'
        ) {
          uncertainCommands.set(commandId, sessionId);
        }

        return result({ sessionId, commandId, ...receipt });
      } finally {
        if (!replay) {
          lease.commandTurn = undefined;
          lease.commandInFlight = false;
        }
      }
    },
  );

  server.registerTool(
    'voiceover_session_status',
    {
      description: 'Get the session state, a command receipt, or the desktop cleanup verification.',
      inputSchema: z.strictObject({
        sessionId: identity.optional(),
        commandId: identity.optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ sessionId, commandId }) => {
      const lease = find(sessionId);
      if (!lease) {
        return result({ outcome: 'missing' });
      }
      const receipt = commandId ? lease.session?.receipt(commandId) : undefined;

      return result({ ...status(lease), receipt });
    },
  );

  server.registerTool(
    'voiceover_session_close',
    {
      description:
        'Close the owned Safari session and verify cleanup. Poll status if cleanup is still running.',
      inputSchema: z.strictObject({ sessionId: identity }),
      annotations: { idempotentHint: true, openWorldHint: false },
    },
    async ({ sessionId }, ctx) => {
      const lease = find(sessionId);
      if (!lease) {
        return result({ outcome: 'missing' });
      }
      const wait = new AbortController();
      const signal = AbortSignal.any([wait.signal, ctx.mcpReq.signal]);
      try {
        await Promise.race([close(lease), delay(1_500, undefined, { signal })]);

        return result(status(lease));
      } finally {
        wait.abort();
      }
    },
  );

  return {
    interrupt(turn: Turn) {
      if (current && (matches(current.owner, turn) || matches(current.commandTurn, turn))) {
        void close(current);
      }
    },
    shutdown() {
      shutdownTask ??= (async () => {
        if (!current) {
          return;
        }
        await close(current);
        const cleanup = status(current).cleanup;
        if (cleanup?.status === 'unverified') {
          console.error('Voiceover cleanup was unverified.', cleanup);
        }
      })();

      return shutdownTask;
    },
  };
}
