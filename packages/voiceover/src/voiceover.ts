import { openCompanionSession } from '../../voiceover-protocol/src/session-client';
import {
  errorMessage,
  parseTarget,
  type SessionFor,
  type VoiceOverTarget,
} from '../../voiceover-protocol/src/session';
import { accessSchema } from '../../voiceover-protocol/src/transport';

export async function openVoiceOver<T extends VoiceOverTarget>(
  input: T,
  { signal }: { signal?: AbortSignal } = {},
): Promise<SessionFor<T>> {
  return (await openSession(input, signal)).session as SessionFor<T>;
}

async function openSession(input: VoiceOverTarget, signal?: AbortSignal) {
  const target = parseTarget(input);
  signal?.throwIfAborted();
  const configuration = process.env.ACCESSLINT_VOICEOVER_COMPANION;
  if (configuration === undefined) {
    throw new Error('Open VoiceOver Companion and choose Copy SDK Access in Settings.');
  }

  let access: ReturnType<typeof accessSchema.parse>;
  try {
    access = accessSchema.parse(
      JSON.parse(Buffer.from(configuration, 'base64url').toString('utf8')),
    );
  } catch {
    throw new Error('Copy fresh SDK access from VoiceOver Companion Settings.');
  }

  return openCompanionSession(access, target, signal);
}

export async function withVoiceOver<T, TInput extends VoiceOverTarget = VoiceOverTarget>(
  input: TInput,
  use: (session: SessionFor<TInput>) => Promise<T> | T,
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  const { session, close, lostFocus } = await openSession(input, signal);

  const cancel = () => {
    void close(errorMessage(signal?.reason), true);
  };

  signal?.addEventListener('abort', cancel, { once: true });

  try {
    let value: T;

    try {
      signal?.throwIfAborted();
      value = await use(session as SessionFor<TInput>);
    } catch (error) {
      const cleanup = await close(errorMessage(error), true);
      const diagnostics = cleanup.diagnostics ? '\nDiagnostics: ' + cleanup.diagnostics : '';

      if (cleanup.status !== 'verified') {
        throw new AggregateError(
          [error, cleanup],
          'VoiceOver session failed and cleanup was unverified.' + diagnostics,
        );
      }

      throw error;
    }

    const cleanup = await session.close();

    if (cleanup.status !== 'verified') {
      throw new Error(
        `${cleanup.reason}\nVoiceOver cleanup was unverified. Diagnostics: ${cleanup.diagnostics}`,
      );
    }

    const focusError = lostFocus();
    if (focusError) {
      throw new Error(focusError);
    }

    signal?.throwIfAborted();

    return value;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
