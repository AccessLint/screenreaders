import type { VoiceOverSession } from '@accesslint/voiceover';

type Sample = {
  cursorText?: string | null;
  lastPhrase?: string | null;
  source?: string;
};

export function createSessionView() {
  let sample: Sample | undefined;
  let timer: NodeJS.Timeout | undefined;
  let capture: AbortController | undefined;
  let error: string | undefined;

  function interrupt() {
    capture?.abort();
  }

  function stop() {
    clearTimeout(timer);
    timer = undefined;
    error = undefined;
    interrupt();
  }

  function snapshot() {
    return { phase: 'ready', watching: !!timer, sample, error };
  }

  return {
    interrupt,
    close() {
      stop();
      sample = undefined;
    },
    observe({ cursorText, lastPhrase, source }: Sample) {
      sample = { cursorText, lastPhrase, source };
    },
    async read(session: VoiceOverSession, signal: AbortSignal, enabled?: boolean) {
      if (enabled === false) {
        stop();
      } else if (enabled && !timer) {
        error = undefined;
        timer = setTimeout(stop, 6000);
        timer.unref();
      }

      if (!timer) {
        return snapshot();
      }
      timer.refresh();
      if (capture || session.status().phase !== 'ready') {
        return { ...snapshot(), busy: true };
      }

      if (!session.preview) {
        stop();
        error = 'This worker does not support live preview. Update the guest worker.';

        return snapshot();
      }

      const request = new AbortController();
      capture = request;
      const lifetime = AbortSignal.any([
        request.signal,
        session.signal,
        signal,
        AbortSignal.timeout(4500),
      ]);
      try {
        const frame = await session.preview(lifetime);
        lifetime.throwIfAborted();
        if (!frame) {
          stop();
          error = 'Grant Screen Recording to AccessLint VoiceOver Observer in the guest.';

          return snapshot();
        }

        return { ...snapshot(), frame };
      } catch {
        if (!request.signal.aborted && !signal.aborted && !session.signal.aborted) {
          stop();
          error = 'Could not capture the test window. Keep Safari in front and try again.';
        }

        return { ...snapshot(), busy: !!timer };
      } finally {
        capture = undefined;
      }
    },
  };
}
