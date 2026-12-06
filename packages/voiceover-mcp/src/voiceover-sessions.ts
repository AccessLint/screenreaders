import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  VoiceOverApplicationSession,
  VoiceOverCleanup,
  VoiceOverSession,
} from '@accesslint/voiceover';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { actInput, type createVoiceOverActions } from './voiceover-tools.ts';

export const identity = z.string().min(1).max(256);
const openInput = z
  .strictObject({
    url: z.string().min(1).optional().describe('An authorized HTTP or HTTPS test URL.'),
    applicationId: z.string().min(1).optional().describe('Bundle ID of the foreground app.'),
  })
  .refine(({ url, applicationId }) => (url === undefined) !== (applicationId === undefined), {
    message: 'Supply either url or applicationId.',
  });
const commandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('read') }),
  z.strictObject({
    kind: z.literal('move'),
    direction: z.enum(['forward', 'backward', 'in', 'out']),
  }),
  z.strictObject({ kind: z.literal('observe') }),
  actInput.extend({ kind: z.literal('act') }),
]);
const commandInput = z.strictObject({
  sessionId: identity,
  commandId: identity,
  command: commandSchema,
});
const codexMetadata = z.object({
  sessionId: identity,
  'x-codex-turn-metadata': z.object({ turn_id: identity }),
});
type Turn = { sessionId: string; turnId: string };
type Options = { signal?: AbortSignal; turn?: Turn };
type Session = VoiceOverSession | VoiceOverApplicationSession;
type OpenSession = (
  target: URL | { applicationId: string },
  options: { signal: AbortSignal },
) => Promise<Session>;
type Command = z.infer<typeof commandSchema>;
type ScopedCommand = Extract<Command, { kind: 'observe' | 'act' }>;
type Actions = ReturnType<typeof createVoiceOverActions>;
type Receipt = {
  outcome: string;
  dispatch: 'not-sent' | 'sent' | 'unknown';
  reason?: string;
  scopeLost?: true;
};
type CommandRecord = { input: string; receipt?: Receipt };
type Lease = {
  id: string;
  controller: AbortController;
  owner?: Turn;
  commandTurn?: Turn;
  opening: Promise<void>;
  session?: Session;
  inFlight?: Promise<Receipt>;
  closing?: Promise<void>;
  cleanup?: VoiceOverCleanup;
  failure?: string;
  desktopBusy?: boolean;
  commands: Map<string, CommandRecord>;
};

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

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function blocked(reason: string): Receipt {
  return { outcome: 'blocked', dispatch: 'not-sent', reason };
}

function matches(left: Turn | undefined, right: Turn) {
  return left?.sessionId === right.sessionId && left.turnId === right.turnId;
}

async function runAppleScript(
  actions: Actions,
  session: Session,
  command: ScopedCommand,
  signal: AbortSignal,
): Promise<Receipt> {
  let dispatch: Receipt['dispatch'] = 'not-sent';
  try {
    const window = await session.window({ signal });
    const observation =
      command.kind === 'observe'
        ? await actions.observe(window, { signal })
        : await actions.act(window, command, { signal });
    if ('actionStatus' in observation) {
      dispatch = observation.actionStatus;
    }
    const after = await session.window({ signal });
    if (
      after.bundleId !== window.bundleId ||
      after.processId !== window.processId ||
      after.windowTitle !== window.windowTitle
    ) {
      throw new Error('The foreground window title changed during the command.');
    }

    return { ...observation, dispatch, reason: observation.message };
  } catch (error) {
    return { outcome: 'interrupted', dispatch, reason: message(error), scopeLost: true };
  }
}

export function createVoiceOverSessions(openSession: OpenSession, actions: Actions) {
  let current: Lease | undefined;
  let previous: Lease | undefined;
  let shutdownTask: Promise<void> | undefined;
  const uncertain = new Map<string, string>();
  const commandLimit = 256;

  function find(id?: string) {
    if (id === undefined || id === current?.id) {
      return current;
    }

    return id === previous?.id ? previous : undefined;
  }

  function status(lease: Lease) {
    const sdk = lease.session?.status();
    const cleanup = lease.cleanup ?? sdk?.cleanup;
    const phase =
      cleanup || lease.failure
        ? 'closed'
        : lease.closing
          ? 'closing'
          : lease.inFlight && sdk?.phase === 'ready'
            ? 'busy'
            : (sdk?.phase ?? 'opening');

    return {
      sessionId: lease.id,
      phase,
      url: lease.session && 'url' in lease.session ? lease.session.url : undefined,
      applicationId:
        lease.session && 'applicationId' in lease.session ? lease.session.applicationId : undefined,
      capabilities: lease.session ? ['read', 'move', 'observe', 'act'] : undefined,
      expiresAt: sdk?.expiresAt,
      idleExpiresAt: phase === 'ready' ? sdk?.idleExpiresAt : undefined,
      cleanup,
      reason: lease.failure,
    };
  }

  function close(lease: Lease) {
    lease.closing ??= (async () => {
      lease.controller.abort(new Error('The VoiceOver session is closing.'));
      await lease.opening;
      await lease.inFlight;
      if (lease.session) {
        lease.cleanup = await lease.session.close();
      }
    })().catch((error: unknown) => {
      lease.failure = message(error);
      lease.cleanup = {
        status: 'unverified',
        voiceover: 'unverified',
        browser: 'unverified',
        reason: lease.failure,
      };
    });

    return lease.closing;
  }

  return {
    async open(input: z.infer<typeof openInput>, options: Options = {}) {
      if (shutdownTask) {
        return { outcome: 'blocked', reason: 'The MCP connection is closing.' };
      }

      if (current && (status(current).phase !== 'closed' || current.inFlight)) {
        return { outcome: 'busy', ...status(current) };
      }

      if (uncertain.size >= commandLimit) {
        return {
          outcome: 'blocked',
          reason: 'This connection has reached its uncertain command limit.',
        };
      }

      const controller = new AbortController();
      const signal = options.signal
        ? AbortSignal.any([controller.signal, options.signal])
        : controller.signal;
      const lease: Lease = {
        id: randomUUID(),
        controller,
        owner: options.turn,
        opening: Promise.resolve(),
        commands: new Map(),
      };
      previous = current;
      current = lease;
      lease.opening = Promise.resolve()
        .then(async () => {
          signal.throwIfAborted();
          if (input.applicationId !== undefined) {
            lease.session = await openSession({ applicationId: input.applicationId }, { signal });
          } else {
            const url = input.url && URL.parse(input.url);
            if (!url) {
              throw new Error(
                'Provide an absolute HTTP or HTTPS URL without embedded credentials.',
              );
            }
            lease.session = await openSession(url, { signal });
          }
        })
        .catch((error: unknown) => {
          lease.failure = message(error);
          lease.desktopBusy =
            error instanceof Error && 'code' in error && error.code === 'VOICEOVER_DESKTOP_BUSY';
          if (error instanceof Error && 'cleanup' in error) {
            lease.cleanup = error.cleanup as VoiceOverCleanup;
          }
        });
      await lease.opening;
      if (signal.aborted) {
        await close(lease);
      }

      return {
        outcome:
          lease.session && !signal.aborted ? 'opened' : lease.desktopBusy ? 'busy' : 'blocked',
        ...status(lease),
      };
    },

    async command(
      { sessionId, commandId, command }: z.infer<typeof commandInput>,
      options: Options = {},
    ) {
      const lease = find(sessionId);
      if (!lease?.session) {
        return { outcome: 'missing', dispatch: 'not-sent' };
      }
      const session = lease.session;
      const input = JSON.stringify(command);
      const prior = lease.commands.get(commandId);
      if (prior) {
        return {
          sessionId,
          commandId,
          ...(prior.input !== input
            ? blocked('This command ID was used for a different command.')
            : (prior.receipt ?? { outcome: 'pending', dispatch: 'unknown' })),
        };
      }

      if (uncertain.has(commandId)) {
        return blocked('This command might have reached VoiceOver in an earlier session.');
      }

      if (lease !== current || lease.controller.signal.aborted || session.signal.aborted) {
        return blocked('The VoiceOver session is closing or closed.');
      }

      if (lease.inFlight) {
        return { outcome: 'busy', dispatch: 'not-sent' };
      }

      if (lease.commands.size >= commandLimit) {
        return blocked('The session command limit was reached. Close the session.');
      }

      const signals = [lease.controller.signal, session.signal];
      if (options.signal) {
        signals.push(options.signal);
      }
      const signal = AbortSignal.any(signals);
      const record: CommandRecord = { input };
      lease.commands.set(commandId, record);
      lease.commandTurn = options.turn;
      lease.inFlight = Promise.resolve().then(async () => {
        if (signal.aborted) {
          return { outcome: 'interrupted', dispatch: 'not-sent', reason: message(signal.reason) };
        }

        try {
          return command.kind === 'act' || command.kind === 'observe'
            ? await runAppleScript(actions, session, command, signal)
            : await session.run({ id: commandId, command }, { signal });
        } catch (error) {
          return { outcome: 'interrupted', dispatch: 'unknown', reason: message(error) };
        }
      });
      const receipt = await lease.inFlight;
      record.receipt = receipt;
      lease.commandTurn = undefined;
      lease.inFlight = undefined;
      if (receipt.outcome === 'interrupted' && receipt.dispatch !== 'not-sent') {
        uncertain.set(commandId, sessionId);
      }

      if (
        receipt.outcome === 'interrupted' &&
        (receipt.dispatch === 'unknown' || receipt.scopeLost || signal.aborted)
      ) {
        void close(lease);
      }

      return { sessionId, commandId, ...receipt };
    },

    status(sessionId?: string, commandId?: string) {
      const lease = find(sessionId);
      if (!lease) {
        return { outcome: 'missing' };
      }
      const record = commandId && lease.commands.get(commandId);

      return {
        ...status(lease),
        receipt: record
          ? (record.receipt ?? { outcome: 'pending', dispatch: 'unknown' })
          : undefined,
      };
    },

    async close(sessionId: string, signal?: AbortSignal) {
      const lease = find(sessionId);
      if (!lease) {
        return { outcome: 'missing' };
      }
      const wait = new AbortController();
      try {
        await Promise.race([
          close(lease),
          delay(1_500, undefined, {
            signal: signal ? AbortSignal.any([signal, wait.signal]) : wait.signal,
          }),
        ]);

        return status(lease);
      } finally {
        wait.abort();
      }
    },

    interrupt(turn: Turn) {
      if (current && (matches(current.owner, turn) || matches(current.commandTurn, turn))) {
        void close(current);
      }
    },

    shutdown() {
      shutdownTask ??= (async () => {
        if (current) {
          await close(current);
          const { cleanup } = status(current);
          if (cleanup?.status === 'unverified') {
            console.error('VoiceOver cleanup was unverified.', cleanup);
          }
        }
      })();

      return shutdownTask;
    },
  };
}

export function registerSessionTools(
  server: McpServer,
  sessions: ReturnType<typeof createVoiceOverSessions>,
) {
  server.registerTool(
    'voiceover_session_open',
    {
      description:
        'Open a developer-authorized HTTP(S) URL in a dedicated Safari window, or attach to the foreground window of a running macOS application by bundle identifier. The SDK starts VoiceOver if needed.',
      inputSchema: openInput,
      annotations: { openWorldHint: true },
    },
    async (input, { mcpReq: { signal, _meta } }) =>
      result(await sessions.open(input, { signal, turn: getTurn(_meta) })),
  );
  server.registerTool(
    'voiceover_session_command',
    {
      description:
        'Read or move the VoiceOver cursor with the SDK. Use observe for the last phrase and cursor text, or act for a guarded AppleScript action such as opening the rotor or sending a key. Reuse a command ID only to retrieve its receipt.',
      inputSchema: commandInput,
      annotations: { openWorldHint: true },
    },
    async (input, { mcpReq: { signal, _meta } }) =>
      result(await sessions.command(input, { signal, turn: getTurn(_meta) })),
  );
  server.registerTool(
    'voiceover_session_status',
    {
      description: 'Get session status, a command receipt, or the desktop cleanup verification.',
      inputSchema: z.strictObject({
        sessionId: identity.optional(),
        commandId: identity.optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ sessionId, commandId }) => result(sessions.status(sessionId, commandId)),
  );
  server.registerTool(
    'voiceover_session_close',
    {
      description:
        'Close the session and verify desktop cleanup. Poll status while cleanup is running.',
      inputSchema: z.strictObject({ sessionId: identity }),
      annotations: { idempotentHint: true, openWorldHint: false },
    },
    async ({ sessionId }, { mcpReq: { signal } }) =>
      result(await sessions.close(sessionId, signal)),
  );
}
