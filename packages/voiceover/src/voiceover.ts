import { openLocalSession } from './local-session';
import {
  errorMessage,
  type SessionFor,
  type VoiceOverSessionOptions,
  type VoiceOverTarget,
} from './session';

export async function openVoiceOver<T extends VoiceOverTarget>(
  input: T,
  { signal, backend }: VoiceOverSessionOptions = {},
): Promise<SessionFor<T>> {
  return (await openLocalSession(input, signal, backend)).session as SessionFor<T>;
}

export async function withVoiceOver<T, TInput extends VoiceOverTarget = VoiceOverTarget>(
  input: TInput,
  use: (session: SessionFor<TInput>) => Promise<T> | T,
  { signal, backend }: VoiceOverSessionOptions = {},
): Promise<T> {
  const { session, close, lostFocus } = await openLocalSession(input, signal, backend);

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
