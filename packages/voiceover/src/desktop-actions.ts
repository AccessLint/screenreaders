import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { VoiceOverWindow } from './voiceover';

const inputScript = 'send-key.applescript';
const observationScript = 'observe.applescript';
const afterLastCharacter = '(?![\\s\\S])';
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

export const voiceOverActionInput = z.strictObject({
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

export const desktopCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('observe') }),
  voiceOverActionInput.extend({ kind: z.literal('act') }),
]);
export type VoiceOverDesktopCommand = z.infer<typeof desktopCommandSchema>;

const sampleSchema = z.object({
  phrase: z.string(),
  voiceOverCursor: z.string(),
  keyboardCursor: z.string(),
});

type Observation = z.infer<typeof sampleSchema> & { timeMs: number };
type Options = { signal?: AbortSignal };
export type RunScript = (
  script: typeof inputScript | typeof observationScript,
  args: string[],
  options?: Options,
) => Promise<string>;

export type ObserveResult = {
  outcome: 'observed' | 'blocked';
  message?: string;
  observation?: Observation;
};

export type ActResult = {
  outcome: 'observed' | 'blocked' | 'interrupted';
  actionStatus: 'not-sent' | 'sent' | 'unknown';
  message?: string;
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

function targetArgs({ bundleId, windowTitle, processId }: VoiceOverWindow) {
  return [bundleId, windowTitle, String(processId)];
}

export function createVoiceOverActions(runScript: RunScript) {
  async function checkTarget(target: VoiceOverWindow, options?: Options) {
    const output = await runScript(inputScript, ['target', ...targetArgs(target)], options);
    if (Number(output) !== target.processId) {
      throw new Error('The foreground application process changed.');
    }
  }

  async function sample(target: VoiceOverWindow, options?: Options): Promise<Observation> {
    await checkTarget(target, options);
    const output = await runScript(observationScript, ['sample'], options);
    const timeMs = Date.now();
    await checkTarget(target, options);

    return { timeMs, ...sampleSchema.parse(JSON.parse(output)) };
  }

  return {
    async observe(target: VoiceOverWindow, options?: Options): Promise<ObserveResult> {
      try {
        return { outcome: 'observed', observation: await sample(target, options) };
      } catch (error) {
        return { outcome: 'blocked', message: describeError(error) };
      }
    },

    async act(
      target: VoiceOverWindow,
      { action, text, observationMs, expectedPhrase }: z.infer<typeof voiceOverActionInput>,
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

      let baseline: Observation;
      try {
        baseline = await sample(target, options);
        options?.signal?.throwIfAborted();
      } catch (error) {
        return blocked(describeError(error));
      }

      const details = { action, baseline };
      const inputArgs =
        action === 'type-test-text' && text !== undefined
          ? [action, target.bundleId, target.windowTitle, text, String(target.processId)]
          : [action, ...targetArgs(target)];

      const sequentialNavigation = action === 'vo-next' || action === 'vo-previous';
      const captureMs =
        observationMs ?? (sequentialNavigation ? navigationObservationMs : defaultObservationMs);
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
          const next = await sample(target, options);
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
    },
  };
}
