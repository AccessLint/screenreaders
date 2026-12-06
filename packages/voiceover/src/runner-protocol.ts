import { isPid } from './desktop-lock';

export interface XCTestBootstrap {
  version: 4;
  endpoint: string;
  credential: string;
  webKitTitleMarker: string;
}

export type XCTestReply =
  | { sequence: number; dispatch: 'sent'; speech?: string; reason?: never }
  | { sequence: number; dispatch: 'sent' | 'not-sent' | 'unknown'; reason: string; speech?: never };

export const runnerEvents = [
  'runner-started',
  'target-matched',
  'voiceover-owned',
  'voiceover-settled',
  'enable-failed',
  'restored',
  'ready',
] as const;

export type RunnerEvent = (typeof runnerEvents)[number];
export type RunnerOperation = 'read' | 'forward' | 'backward' | 'in' | 'out';
type PIDEvent = 'runner-started' | 'target-matched';
type OwnershipEvent = 'voiceover-owned';
export type RunnerMessage =
  | { kind: 'event'; event: PIDEvent; pid: number }
  | { kind: 'event'; event: OwnershipEvent; initiallyEnabled: boolean; session?: number }
  | { kind: 'event'; event: Exclude<RunnerEvent, PIDEvent | OwnershipEvent> }
  | { kind: 'reply'; reply: XCTestReply };

export type RunnerRequest =
  | { kind: 'ack'; event: RunnerEvent }
  | { kind: 'command'; sequence: number; operation: RunnerOperation }
  | { kind: 'heartbeat' | 'cancel' };

export function decodeRunnerMessage(json: string): RunnerMessage {
  const value: unknown = JSON.parse(json);
  if (value && typeof value === 'object' && 'kind' in value) {
    if (value.kind === 'event' && 'event' in value) {
      const event = value.event as RunnerEvent;
      if (event === 'runner-started' || event === 'target-matched') {
        if ('pid' in value && isPid(value.pid)) return { kind: 'event', event, pid: value.pid };
      } else if (event === 'voiceover-owned') {
        const session = 'session' in value ? value.session : undefined;
        if (
          'initiallyEnabled' in value &&
          typeof value.initiallyEnabled === 'boolean' &&
          (session === undefined || (typeof session === 'number' && Number.isSafeInteger(session)))
        ) {
          return { kind: 'event', event, initiallyEnabled: value.initiallyEnabled, session };
        }
      } else if (runnerEvents.includes(event)) {
        return { kind: 'event', event };
      }
    }
    if (value.kind === 'reply' && 'reply' in value) {
      return { kind: 'reply', reply: validateReply(value.reply) };
    }
  }
  throw new Error('XCTest returned a malformed VoiceOver runner message.');
}

function validateReply(value: unknown): XCTestReply {
  if (value && typeof value === 'object' && 'sequence' in value && 'dispatch' in value) {
    const { sequence, dispatch } = value;
    const speech = 'speech' in value ? value.speech : undefined;
    const reason = 'reason' in value ? value.reason : undefined;

    if (typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > 0) {
      if (
        reason === undefined &&
        dispatch === 'sent' &&
        (speech === undefined || typeof speech === 'string')
      ) {
        return { sequence, dispatch, speech };
      }

      if (
        typeof reason === 'string' &&
        speech === undefined &&
        (dispatch === 'sent' || dispatch === 'not-sent' || dispatch === 'unknown')
      ) {
        return { sequence, dispatch, reason };
      }
    }
  }

  throw new Error('XCTest returned a malformed VoiceOver reply.');
}
