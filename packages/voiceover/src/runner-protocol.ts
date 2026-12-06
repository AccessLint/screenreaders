import * as z from 'zod';

const sequence = z.int().positive();
const operation = z.enum(['read', 'forward', 'backward', 'in', 'out']);

const pidEvent = z.enum(['runner-started', 'target-matched']);
const ownershipEvent = z.literal('voiceover-owned');
const statusEvent = z.enum(['voiceover-settled', 'enable-failed', 'restored', 'ready']);
const runnerEvent = z.union([pidEvent, ownershipEvent, statusEvent]);

export const bootstrapVersion = 4;

export const bootstrapSchema = z.object({
  version: z.literal(bootstrapVersion),
  endpoint: z.string().regex(/^ws:\/\/127\.0\.0\.1:[0-9]+\/$/),
  credential: z.string(),
  webKitTitleMarker: z.string().min(1),
});

export const hostToRunnerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ack'), event: runnerEvent }),
  z.object({ kind: z.literal('command'), sequence, operation }),
  z.object({ kind: z.enum(['heartbeat', 'cancel']) }),
]);

const replySchema = z.xor([
  z.object({
    sequence,
    dispatch: z.literal('sent'),
    speech: z.string().optional(),
    reason: z.never().optional(),
  }),
  z.object({
    sequence,
    dispatch: z.enum(['sent', 'not-sent', 'unknown']),
    reason: z.string(),
    speech: z.never().optional(),
  }),
]);

const eventMessage = z.object({ kind: z.literal('event') });

export const runnerToHostSchema = z.discriminatedUnion('kind', [
  z.discriminatedUnion('event', [
    eventMessage.extend({ event: pidEvent, pid: z.int32().positive() }),
    eventMessage.extend({
      event: ownershipEvent,
      initiallyEnabled: z.boolean(),
      session: z.int().optional(),
    }),
    eventMessage.extend({ event: statusEvent }),
  ]),
  z.object({ kind: z.literal('reply'), reply: replySchema }),
]);

export type XCTestBootstrap = z.infer<typeof bootstrapSchema>;
export type XCTestReply = z.infer<typeof replySchema>;
export type RunnerEvent = z.infer<typeof runnerEvent>;
export type RunnerOperation = z.infer<typeof operation>;
export type RunnerMessage = z.infer<typeof runnerToHostSchema>;
export type RunnerRequest = z.infer<typeof hostToRunnerSchema>;

export function decodeRunnerMessage(json: string): RunnerMessage {
  const value: unknown = JSON.parse(json);
  const result = runnerToHostSchema.safeParse(value);
  if (result.success) return result.data;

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
