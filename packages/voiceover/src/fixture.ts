import { captureVoiceOver, type VoiceOverTranscript } from './voiceover';

/** Shared lifetime for the Playwright and Vitest capture fixtures. */
export async function useVoiceOverCapture(
  use: (capture: typeof captureVoiceOver) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const controller = new AbortController();
  const scopeSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  const pending = new Set<Promise<VoiceOverTranscript>>();

  try {
    await use((url, options = {}) => {
      const { signal } = options;
      const capture = captureVoiceOver(url, {
        ...options,
        signal: signal ? AbortSignal.any([scopeSignal, signal]) : scopeSignal,
      });
      pending.add(capture);
      const settled = () => pending.delete(capture);
      void capture.then(settled, settled);

      return capture;
    });
  } finally {
    controller.abort();
    await Promise.allSettled(pending);
  }
}
