import { setTimeout as delay } from 'node:timers/promises';
import type {
  PendingReceipt,
  VoiceOverCleanup,
  VoiceOverCommand,
  VoiceOverCommandReceipt,
  VoiceOverSession,
} from '@accesslint/voiceover-protocol';

type Options = { signal: AbortSignal };
type OpenSession = (target: URL, options: Options) => Promise<VoiceOverSession>;
type Receipt = VoiceOverCommandReceipt | PendingReceipt;
type CommandRecord = { input: string; receipt?: Receipt };
export type HostedCommandRequest = {
  sessionId: string;
  commandId: string;
  command: VoiceOverCommand;
};
type Session = {
  id: string;
  controller: AbortController;
  opening: Promise<void>;
  session?: VoiceOverSession;
  inFlight?: Promise<Receipt>;
  closing?: Promise<void>;
  cleanup?: VoiceOverCleanup;
  failure?: string;
  desktopBusy?: boolean;
  commands: Map<string, CommandRecord>;
};

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function blocked(reason: string): Receipt {
  return { outcome: 'blocked', dispatch: 'not-sent', reason };
}

export function createVoiceOverSessions(openSession: OpenSession) {
  let current: Session | undefined;
  let shutdownTask: Promise<void> | undefined;
  const commandLimit = 256;

  function find(id: string) {
    return current?.id === id ? current : undefined;
  }

  function status(lease: Session) {
    const sdk = lease.session?.status();
    const cleanup = lease.cleanup ?? sdk?.cleanup;
    const phase =
      cleanup || lease.failure ? 'closed' : lease.closing ? 'closing' : (sdk?.phase ?? 'opening');

    return { phase, cleanup };
  }

  function close(lease: Session) {
    lease.closing ??= (async () => {
      lease.controller.abort(new Error('The VoiceOver session is closing.'));
      await lease.opening;
      await lease.inFlight;
      if (lease.session) {
        lease.cleanup = await lease.session.close();
      }
    })().catch((error: unknown) => {
      lease.cleanup = {
        status: 'unverified',
        voiceover: 'unverified',
        browser: 'unverified',
        reason: message(error),
      };
    });

    return lease.closing;
  }

  return {
    async open(target: URL, { sessionId, signal: opening }: Options & { sessionId: string }) {
      if (shutdownTask) {
        return { outcome: 'blocked', reason: 'The MCP connection is closing.' };
      }

      if (current) {
        return { outcome: 'busy' };
      }

      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, opening]);
      const lease: Session = {
        id: sessionId,
        controller,
        opening: Promise.resolve(),
        commands: new Map(),
      };
      current = lease;
      lease.opening = Promise.resolve()
        .then(async () => {
          signal.throwIfAborted();
          lease.session = await openSession(target, { signal });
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
      { sessionId, commandId, command }: HostedCommandRequest,
      { signal: requestSignal }: Options,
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

      if (lease.controller.signal.aborted || session.signal.aborted) {
        return blocked('The VoiceOver session is closing or closed.');
      }

      if (lease.inFlight) {
        return { outcome: 'busy', dispatch: 'not-sent' };
      }

      if (lease.commands.size >= commandLimit) {
        return blocked('The session command limit was reached. Close the session.');
      }

      const signal = AbortSignal.any([lease.controller.signal, session.signal, requestSignal]);
      const record: CommandRecord = { input };
      lease.commands.set(commandId, record);
      lease.inFlight = Promise.resolve().then(async () => {
        if (signal.aborted) {
          return { outcome: 'interrupted', dispatch: 'not-sent', reason: message(signal.reason) };
        }

        try {
          return await session.run({ id: commandId, command }, { signal });
        } catch (error) {
          return { outcome: 'interrupted', dispatch: 'unknown', reason: message(error) };
        }
      });
      const receipt = await lease.inFlight;
      record.receipt = receipt;
      lease.inFlight = undefined;
      if (receipt.outcome === 'interrupted' && (receipt.dispatch === 'unknown' || signal.aborted)) {
        void close(lease);
      }

      return { sessionId, commandId, ...receipt };
    },

    status(sessionId: string) {
      const lease = find(sessionId);

      return lease ? status(lease) : { outcome: 'missing' };
    },

    async close(sessionId: string, signal: AbortSignal) {
      const lease = find(sessionId);
      if (!lease) {
        return { outcome: 'missing' };
      }
      const wait = new AbortController();
      try {
        await Promise.race([
          close(lease),
          delay(1_500, undefined, { signal: AbortSignal.any([signal, wait.signal]) }),
        ]);

        return status(lease);
      } finally {
        wait.abort();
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
