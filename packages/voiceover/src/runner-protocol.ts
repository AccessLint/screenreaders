import { applicationIdSchema } from './commands';
import * as z from 'zod';

const sequence = z.int().positive();
const operation = z.enum(['read', 'forward', 'backward', 'in', 'out', 'scope', 'recenter']);

const pidEvent = z.literal('runner-started');
const ownershipEvent = z.literal('voiceover-owned');
const focusLostEvent = z.literal('focus-lost');
const statusEvent = z.enum([
  'target-matched',
  'voiceover-settled',
  'enable-failed',
  'restored',
  'ready',
]);
const runnerEvent = z.union([pidEvent, ownershipEvent, focusLostEvent, statusEvent]);

export const bootstrapVersion = 8;

const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('safari'), titleMarker: z.string().min(1) }),
  z.object({ kind: z.literal('application'), applicationId: applicationIdSchema }),
]);

export const bootstrapSchema = z.object({
  version: z.literal(bootstrapVersion),
  endpoint: z.string().regex(/^ws:\/\/127\.0\.0\.1:[0-9]+\/$/),
  credential: z.string(),
  target: targetSchema,
});

export const hostToRunnerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ack'), event: runnerEvent }),
  z.object({ kind: z.literal('command'), sequence, operation }),
  z.object({ kind: z.enum(['heartbeat', 'cancel']) }),
]);

const completedReply = z.object({
  sequence,
  dispatch: z.literal('sent'),
  speech: z.string().optional(),
  reason: z.never().optional(),
  target: z
    .object({
      bundleId: applicationIdSchema,
      processId: z.int32().positive(),
      windowTitle: z.string().min(1),
    })
    .optional(),
});

const replySchema = z.xor([
  completedReply.extend({
    cursorProgress: z.enum(['changed', 'unchanged', 'unknown']).optional(),
    cursorProgressSource: z.never().optional(),
  }),
  completedReply.extend({
    cursorProgress: z.enum(['changed', 'unchanged']),
    cursorProgressSource: z.enum(['cursor-sample', 'speech']),
  }),
  z.object({
    sequence,
    dispatch: z.enum(['sent', 'not-sent', 'unknown']),
    reason: z.string(),
    speech: z.never().optional(),
    cursorProgress: z.never().optional(),
    cursorProgressSource: z.never().optional(),
    target: z.never().optional(),
  }),
]);

const eventMessage = z.object({ kind: z.literal('event') });
const focusLoss = eventMessage.extend({
  event: focusLostEvent,
  command: z.object({ sequence, dispatch: z.enum(['sent', 'not-sent', 'unknown']) }).optional(),
});

export const runnerToHostSchema = z.discriminatedUnion('kind', [
  z.discriminatedUnion('event', [
    eventMessage.extend({ event: pidEvent, pid: z.int32().positive() }),
    eventMessage.extend({
      event: ownershipEvent,
      initiallyEnabled: z.boolean(),
      session: z.int().optional(),
    }),
    eventMessage.extend({ event: statusEvent }),
    focusLoss,
  ]),
  z.object({ kind: z.literal('reply'), reply: replySchema }),
]);

export type XCTestBootstrap = z.infer<typeof bootstrapSchema>;
export type RunnerTarget = z.infer<typeof targetSchema>;
export type XCTestReply = z.infer<typeof replySchema>;
export type RunnerReply = XCTestReply & {
  observation?: { cursorText: string | null; lastPhrase: string | null };
};
export type RunnerEvent = z.infer<typeof runnerEvent>;
export type RunnerFocusLoss = z.infer<typeof focusLoss>;
export type RunnerOperation = z.infer<typeof operation>;
export type RunnerMessage = z.infer<typeof runnerToHostSchema>;
export type RunnerRequest = z.infer<typeof hostToRunnerSchema>;

export function decodeRunnerMessage(json: string): RunnerMessage {
  const value: unknown = JSON.parse(json);
  const result = runnerToHostSchema.safeParse(value);
  if (result.success) {
    return result.data;
  }

  if (
    value &&
    typeof value === 'object' &&
    'kind' in value &&
    value.kind === 'reply' &&
    'reply' in value
  ) {
    throw new Error('XCTest returned a malformed VoiceOver reply.');
  }
  throw new Error('XCTest returned a malformed VoiceOver runner message.');
}
