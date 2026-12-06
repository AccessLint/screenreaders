import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod/v4';

const inputScript = 'send-key.applescript';
const observationScript = 'observe.applescript';
const afterLastCharacter = '(?![\\s\\S])';
const startupTimeoutMs = 5000;
const shutdownTimeoutMs = 15000;
const navigationObservationMs = 500;
const defaultObservationMs = 1000;

const actionSchema = z.enum([
  'vo-next',
  'vo-previous',
  'vo-interact',
  'vo-stop-interacting',
  'vo-to-keyboard',
  'vo-activate',
  'vo-rotor',
  'left',
  'right',
  'up',
  'down',
  'return',
  'escape',
  'tab',
  'shift-tab',
  'type-test-text',
]);

const targetSchema = z.strictObject({
  bundleId: z
    .string()
    .max(255)
    .regex(new RegExp(`^[A-Za-z0-9.-]+${afterLastCharacter}`))
    .describe('Bundle identifier of the foreground app, such as com.apple.Safari.'),
  windowTitle: z
    .string()
    .min(1)
    .max(1024)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Process arguments cannot contain NUL bytes.
    .regex(/^[^\x00]+$/u)
    .describe('Exact, unique title of the intended focused window.'),
  processId: z
    .number()
    .int()
    .min(1)
    .max(2147483647)
    .optional()
    .describe('Use the process ID from an earlier result to keep the same app instance.'),
});

const statusInput = z.strictObject({});
const observeInput = z.strictObject({ target: targetSchema });
const actInput = z.strictObject({
  target: targetSchema,
  action: actionSchema,
  text: z
    .string()
    .min(1)
    .max(1024)
    .regex(new RegExp(`^[ -~]+${afterLastCharacter}`))
    .optional()
    .describe('Printable ASCII test data. Required only for type-test-text.'),
  observationMs: z
    .number()
    .int()
    .min(100)
    .max(5000)
    .optional()
    .describe(
      'Maximum time after input to accept samples. Defaults to 500 for sequential navigation and 1000 otherwise.',
    ),
  expectedPhrase: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe(
      'Case-sensitive text to wait for in a fresh VoiceOver phrase. Return early once observed.',
    ),
});

const sampleSchema = z.object({
  phrase: z.string(),
  voiceOverCursor: z.string(),
  keyboardCursor: z.string(),
});

type Target = z.infer<typeof targetSchema>;
type VerifiedTarget = Target & { processId: number };
type Observation = z.infer<typeof sampleSchema> & { timeMs: number };
type Options = { signal?: AbortSignal };
export type TurnIdentity = { sessionId: string; turnId: string };
export type RunScript = (
  script: typeof inputScript | typeof observationScript,
  args: string[],
  options?: Options,
) => Promise<string>;

type LifecycleResult = {
  outcome: 'started' | 'already-running' | 'stopped' | 'not-owned' | 'blocked';
  voiceOverRunning?: boolean;
  message?: string;
};

type ObserveResult = {
  outcome: 'observed' | 'blocked';
  message?: string;
  target?: VerifiedTarget;
  observation?: Observation;
};

type ActResult = {
  outcome: 'observed' | 'blocked' | 'interrupted';
  actionStatus: 'not-sent' | 'sent' | 'unknown';
  message?: string;
  target?: VerifiedTarget;
  action?: z.infer<typeof actionSchema>;
  baseline?: Observation;
  samples?: Observation[];
  after?: Observation;
};

function describeError(error: unknown) {
  const stderr =
    typeof error === 'object' && error !== null && 'stderr' in error ? error.stderr : undefined;
  const reason =
    typeof stderr === 'string' && stderr.trim()
      ? stderr
      : error instanceof Error
        ? error.message
        : String(error);

  return reason.trim().replace(/^.*?execution error: /is, '') || 'The macOS helper failed.';
}

function targetArgs({ bundleId, windowTitle, processId }: Target) {
  return processId === undefined
    ? [bundleId, windowTitle]
    : [bundleId, windowTitle, String(processId)];
}

export function createVoiceOverTools({
  runScript,
  startVoiceOver,
  platform = process.platform,
}: {
  runScript: RunScript;
  startVoiceOver: () => Promise<void>;
  platform?: NodeJS.Platform;
}) {
  let active: Promise<unknown> | undefined;
  let cleanupTask: Promise<LifecycleResult> | undefined;
  let interruptCleanup: Promise<LifecycleResult> | undefined;
  let startingTurn: TurnIdentity | undefined;
  let owned: { instance: string; turn?: TurnIdentity } | undefined;

  async function withTarget<T>(
    operation: () => Promise<T>,
    blocked: (message: string) => T,
  ): Promise<T> {
    if (platform !== 'darwin') {
      return blocked('Use an interactive macOS desktop.');
    }

    if (cleanupTask) {
      return blocked('The VoiceOver MCP is shutting down.');
    }

    if (interruptCleanup) {
      return blocked('The interrupted VoiceOver run is cleaning up.');
    }

    if (active) {
      return blocked('Another VoiceOver tool is using this desktop.');
    }

    const task = Promise.resolve().then(operation);
    active = task;
    try {
      return await task;
    } finally {
      active = undefined;
    }
  }

  function lifecycleBlocked(message: string): LifecycleResult {
    return { outcome: 'blocked', message };
  }

  async function readInstance(options?: Options) {
    const instance = await runScript(observationScript, ['instance'], options);
    if (instance !== owned?.instance) {
      owned = undefined;
    }

    return instance;
  }

  async function readStatus(options?: Options) {
    const output = await runScript(observationScript, ['status'], options);
    if (output !== 'on' && output !== 'off') {
      throw new Error('VoiceOver status is unavailable.');
    }

    return output === 'on';
  }

  async function waitForState<T>(read: () => Promise<T | undefined>, timeoutMs: number) {
    const deadline = performance.now() + timeoutMs;
    while (true) {
      const state = await read();
      if (state !== undefined) {
        return state;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        throw new Error('VoiceOver did not change state before the timeout.');
      }
      await delay(Math.min(150, remaining));
    }
  }

  async function stopVoiceOver(options?: Options): Promise<LifecycleResult> {
    try {
      const current = await readInstance(options);
      if (!owned) {
        return {
          outcome: 'not-owned',
          voiceOverRunning: Boolean(current) && (await readStatus(options)),
        };
      }
      options?.signal?.throwIfAborted();

      // The helper checks the same instance again before turning VoiceOver off.
      const outcome = await runScript(observationScript, ['quit', owned.instance]);
      if (outcome === 'changed') {
        owned = undefined;

        return { outcome: 'not-owned', voiceOverRunning: await readStatus() };
      }

      if (outcome !== 'stopped') {
        throw new Error('The VoiceOver quit result could not be verified.');
      }
      const voiceOverRunning = await waitForState(async () => {
        if (!(await readStatus())) {
          return false;
        }

        if ((await readInstance()) !== current) {
          return true;
        }
      }, shutdownTimeoutMs);
      owned = undefined;

      return { outcome: 'stopped', voiceOverRunning };
    } catch (error) {
      return lifecycleBlocked(describeError(error));
    }
  }

  async function checkTarget(target: Target, options?: Options): Promise<VerifiedTarget> {
    const output = await runScript(inputScript, ['target', ...targetArgs(target)], options);
    const processId = Number(output);
    if (!Number.isSafeInteger(processId) || processId < 1) {
      throw new Error('The target check did not return a valid process ID.');
    }

    if (target.processId !== undefined && processId !== target.processId) {
      throw new Error('The foreground app process changed.');
    }

    return { ...target, processId };
  }

  async function sample(target: Target, options?: Options) {
    const verifiedTarget = await checkTarget(target, options);
    const output = await runScript(observationScript, ['sample'], options);
    const timeMs = Date.now();
    await checkTarget(verifiedTarget, options);

    return {
      target: verifiedTarget,
      observation: { timeMs, ...sampleSchema.parse(JSON.parse(output)) },
    };
  }

  return {
    cleanup() {
      cleanupTask ??= Promise.resolve(interruptCleanup ?? active)
        .catch(() => {})
        .then(() => (owned ? stopVoiceOver() : { outcome: 'not-owned' }));

      return cleanupTask;
    },

    interrupt(turn: TurnIdentity) {
      const matches = (candidate?: TurnIdentity) =>
        candidate?.sessionId === turn.sessionId && candidate.turnId === turn.turnId;
      if (cleanupTask || interruptCleanup || !(matches(startingTurn) || matches(owned?.turn))) {
        return;
      }

      // Drain the cancelled request before touching the owned instance. A launch
      // already dispatched can finish recording ownership after cancellation.
      interruptCleanup = Promise.resolve(active)
        .catch(() => {})
        .then((): Promise<LifecycleResult> | LifecycleResult =>
          matches(owned?.turn) ? stopVoiceOver() : { outcome: 'not-owned' },
        )
        .finally(() => {
          interruptCleanup = undefined;
        });

      return interruptCleanup;
    },

    voiceover_status: {
      description:
        'Check whether VoiceOver is running without starting VoiceOver or inspecting the foreground app.',
      inputSchema: statusInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(_args: z.infer<typeof statusInput>, options?: Options) {
        if (platform !== 'darwin') {
          return { outcome: 'blocked', platform, message: 'Use an interactive macOS desktop.' };
        }
        try {
          return { platform, voiceOverRunning: await readStatus(options) };
        } catch (error) {
          return { outcome: 'blocked', platform, message: describeError(error) };
        }
      },
    },

    voiceover_start: {
      description:
        'Start VoiceOver through the macOS VoiceOverStarter without opening System Settings. Use only for a developer-authorized QA run. Leave a running VoiceOver session in place.',
      inputSchema: statusInput,
      annotations: { idempotentHint: true, destructiveHint: false, openWorldHint: false },
      run(
        _args: z.infer<typeof statusInput>,
        options?: Options & { turn?: TurnIdentity },
      ): Promise<LifecycleResult> {
        return withTarget(async (): Promise<LifecycleResult> => {
          startingTurn = options?.turn;
          try {
            const current = await readInstance(options);
            if (current) {
              if (!(await readStatus(options))) {
                return lifecycleBlocked('VoiceOver is still starting or shutting down.');
              }

              return { outcome: 'already-running', voiceOverRunning: true };
            }
            options?.signal?.throwIfAborted();

            // Finish recording ownership after dispatch even if the client disconnects.
            await startVoiceOver();
            const instance = await waitForState(async () => {
              const instance = await readInstance();
              if (instance && (await readStatus())) {
                return instance;
              }
            }, startupTimeoutMs);
            owned = { instance, turn: options?.turn };

            return { outcome: 'started', voiceOverRunning: true };
          } catch (error) {
            return lifecycleBlocked(describeError(error));
          } finally {
            startingTurn = undefined;
          }
        }, lifecycleBlocked);
      },
    },

    voiceover_stop: {
      description:
        'During QA cleanup, turn off VoiceOver only if this MCP connection started the current instance. Restore temporary Activity settings before calling this tool.',
      inputSchema: statusInput,
      annotations: { idempotentHint: true, openWorldHint: false },
      run(_args: z.infer<typeof statusInput>, options?: Options): Promise<LifecycleResult> {
        return withTarget(() => stopVoiceOver(options), lifecycleBlocked);
      },
    },

    voiceover_observe: {
      description:
        'Sample the desktop-wide VoiceOver phrase and both cursor texts while the specified test window is foreground. The phrase can predate the observation or come from a system notification.',
      inputSchema: observeInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
      run({ target }: z.infer<typeof observeInput>, options?: Options): Promise<ObserveResult> {
        const blocked = (message: string): ObserveResult => ({ outcome: 'blocked', message });

        return withTarget(async () => {
          try {
            return { outcome: 'observed', ...(await sample(target, options)) };
          } catch (error) {
            return blocked(describeError(error));
          }
        }, blocked);
      },
    },

    voiceover_act: {
      description:
        'Send one guarded VoiceOver or keyboard action to the specified foreground test window while sampling phrases and cursors. Verify the current item before activating or typing.',
      inputSchema: actInput,
      annotations: { idempotentHint: false, openWorldHint: true },
      async run(
        { target, action, text, observationMs, expectedPhrase }: z.infer<typeof actInput>,
        options?: Options,
      ): Promise<ActResult> {
        const blocked = (message: string): ActResult => ({
          outcome: 'blocked',
          actionStatus: 'not-sent',
          message,
        });
        if ((action === 'type-test-text') !== (text !== undefined)) {
          return blocked('Supply text only for type-test-text.');
        }

        return withTarget(async () => {
          let initial: Awaited<ReturnType<typeof sample>>;
          try {
            initial = await sample(target, options);
            options?.signal?.throwIfAborted();
          } catch (error) {
            return blocked(describeError(error));
          }

          const { target: verifiedTarget, observation: baseline } = initial;
          const details = { target: verifiedTarget, action, baseline };
          const inputArgs =
            action === 'type-test-text' && text !== undefined
              ? [
                  action,
                  verifiedTarget.bundleId,
                  verifiedTarget.windowTitle,
                  text,
                  String(verifiedTarget.processId),
                ]
              : [action, ...targetArgs(verifiedTarget)];

          const sequentialNavigation = action === 'vo-next' || action === 'vo-previous';
          const captureMs =
            observationMs ??
            (sequentialNavigation ? navigationObservationMs : defaultObservationMs);
          const stopOnCursor =
            expectedPhrase === undefined && observationMs === undefined && sequentialNavigation;
          let phraseWasAbsent =
            expectedPhrase !== undefined && !baseline.phrase.includes(expectedPhrase);
          let expectedPhraseObserved = false;
          const samples: Observation[] = [];
          let deadline = Infinity;
          const input = runScript(inputScript, inputArgs, options).then(
            () => {
              deadline = performance.now() + captureMs;
            },
            (error: unknown) => {
              deadline = -Infinity;
              throw error;
            },
          );

          const sampling = (async () => {
            while (performance.now() <= deadline) {
              const { observation: next } = await sample(verifiedTarget, options);
              const remaining = deadline - performance.now();
              if (remaining < 0) {
                break;
              }
              const previous = samples.at(-1);
              if (
                !previous ||
                next.phrase !== previous.phrase ||
                next.voiceOverCursor !== previous.voiceOverCursor ||
                next.keyboardCursor !== previous.keyboardCursor
              ) {
                samples.push(next);
              }

              if (expectedPhrase !== undefined) {
                const matches = next.phrase.includes(expectedPhrase);
                if (matches && phraseWasAbsent) {
                  expectedPhraseObserved = true;
                }

                if (!matches) {
                  phraseWasAbsent = true;
                }
              }
              const cursorMoved =
                stopOnCursor &&
                next.voiceOverCursor !== '' &&
                next.voiceOverCursor !== baseline.voiceOverCursor;
              if (Number.isFinite(deadline) && (expectedPhraseObserved || cursorMoved)) {
                break;
              }

              if (remaining === 0) {
                break;
              }
              await delay(Math.min(150, remaining), undefined, { signal: options?.signal });
            }
          })();

          // Hold the desktop guard until both routes exit, even after a timeout or cancellation.
          const [sent, captured] = await Promise.allSettled([input, sampling]);
          if (sent.status === 'rejected') {
            const message = describeError(sent.reason);
            if (/\(-(27001|1719)\)$/.test(message)) {
              return { ...blocked(message), ...details };
            }

            return { outcome: 'interrupted', ...details, actionStatus: 'unknown', message };
          }

          const evidence = {
            ...details,
            actionStatus: 'sent' as const,
            samples,
            after: samples.at(-1),
          };
          if (captured.status === 'rejected') {
            return { outcome: 'interrupted', ...evidence, message: describeError(captured.reason) };
          }

          if (samples.length === 0) {
            return {
              outcome: 'interrupted',
              ...evidence,
              message: 'No guarded sample completed within the capture window.',
            };
          }

          return { outcome: 'observed', ...evidence };
        }, blocked);
      },
    },
  };
}
