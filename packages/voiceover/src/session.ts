import type { z } from 'zod';
import {
  applicationIdSchema,
  type navigationCommandSchema,
  parseURL,
  type ActResult,
  type ObserveResult,
  type VoiceOverDesktopCommand,
  type VoiceOverRotorCommand,
} from './commands';

export type VoiceOverCommand = z.infer<typeof navigationCommandSchema>;
export type VoiceOverDirection = Extract<VoiceOverCommand, { kind: 'move' }>['direction'];

export type VoiceOverCursorProgress = 'changed' | 'unchanged' | 'unknown';
export type VoiceOverCursorProgressSource = 'cursor-sample' | 'speech';
export type VoiceOverBackend = 'xctest' | 'apple-events';
export type VoiceOverSessionOptions = {
  signal?: AbortSignal;
  backend?: VoiceOverBackend;
  navigation?: 'exact-url' | 'same-site' | { domains: readonly string[] };
};

export type RejectedReceipt = {
  outcome: 'blocked' | 'interrupted';
  dispatch: 'not-sent' | 'sent' | 'unknown';
  reason: string;
};
export type PendingReceipt = { outcome: 'pending'; dispatch: 'unknown' };

export type VoiceOverCommandReceipt =
  | {
      outcome: 'completed';
      dispatch: 'sent';
      speech: string | null;
      source: 'current-speech' | 'move-response' | 'cursor-text' | 'move-announcement';
      cursorText?: string | null;
      lastPhrase?: string | null;
      cursorProgress?: VoiceOverCursorProgress;
      cursorProgressSource?: VoiceOverCursorProgressSource;
    }
  | RejectedReceipt;

export type VoiceOverDesktopCommandReceipt = (ObserveResult | ActResult | RejectedReceipt) & {
  dispatch: VoiceOverCommandReceipt['dispatch'];
  reason?: string;
  scopeLost?: true;
};

export type SessionCommand = VoiceOverCommand | VoiceOverDesktopCommand | VoiceOverRotorCommand;
export type SessionReceipt = VoiceOverCommandReceipt | VoiceOverDesktopCommandReceipt;

export interface VoiceOverSessionStatus {
  phase: 'ready' | 'busy' | 'closing' | 'closed';
  expiresAt: number;
  idleExpiresAt?: number;
  cleanup?: VoiceOverCleanup;
}

export interface VoiceOverWindow {
  readonly bundleId: string;
  readonly processId: number;
  readonly windowTitle: string;
}

interface VoiceOverSessionControls {
  readonly signal: AbortSignal;
  readonly capabilities: readonly SessionCommand['kind'][];
  currentSpeech(options?: { signal?: AbortSignal }): Promise<string | null>;
  move(direction: VoiceOverDirection, options?: { signal?: AbortSignal }): Promise<string | null>;
  window(options?: { signal?: AbortSignal }): Promise<VoiceOverWindow>;
  status(): VoiceOverSessionStatus;
  receipt(id: string): SessionReceipt | { outcome: 'pending' } | undefined;
  run(
    request: { id: string; command: VoiceOverCommand },
    options?: { signal?: AbortSignal },
  ): Promise<VoiceOverCommandReceipt | PendingReceipt>;
  run(
    request: { id: string; command: SessionCommand },
    options?: { signal?: AbortSignal },
  ): Promise<SessionReceipt | PendingReceipt>;
  close(): Promise<VoiceOverCleanup>;
}

export interface VoiceOverSession extends VoiceOverSessionControls {
  readonly url: string;
  preview?(signal: AbortSignal): Promise<string | null>;
}

export interface VoiceOverApplicationSession extends VoiceOverSessionControls {
  readonly applicationId: string;
}

export type VoiceOverTarget = string | URL | { applicationId: string };
type SafariURL = URL | `${'http' | 'https'}://${string}`;
export type SessionFor<T extends VoiceOverTarget> = T extends SafariURL
  ? VoiceOverSession
  : T extends { applicationId: string } | `${string}.${string}`
    ? VoiceOverApplicationSession
    : VoiceOverSession | VoiceOverApplicationSession;

export class VoiceOverCommandError extends Error {
  constructor(readonly receipt: Exclude<VoiceOverCommandReceipt, { outcome: 'completed' }>) {
    super(receipt.reason);
    this.name = 'VoiceOverCommandError';
  }
}

export class VoiceOverStartupError extends Error {
  constructor(
    cause: unknown,
    readonly cleanup: VoiceOverCleanup,
  ) {
    super(
      errorMessage(cause) + (cleanup.diagnostics ? '\nDiagnostics: ' + cleanup.diagnostics : ''),
      { cause },
    );
    this.name = 'VoiceOverStartupError';
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface VoiceOverCleanup {
  status: 'verified' | 'unverified';
  voiceover: 'restored' | 'unchanged' | 'unverified';
  browser: 'closed' | 'not-launched' | 'unverified';
  reason: string;
  diagnostics?: string;
}

export function parseTarget(input: VoiceOverTarget): { url: string } | { applicationId: string } {
  if (typeof input === 'string') {
    const app = applicationIdSchema.safeParse(input);

    return app.success ? { applicationId: app.data } : { url: parseURL(input) };
  }

  if (input instanceof URL) {
    return { url: parseURL(input) };
  }

  if (!input || !applicationIdSchema.safeParse(input.applicationId).success) {
    throw new Error('Provide a macOS application bundle identifier, such as com.apple.Safari.');
  }

  return { applicationId: input.applicationId };
}
