import { captureVoiceOver, type VoiceOverTranscript } from '@accesslint/voiceover';
import { test as base } from 'vitest';

export { expect } from 'vitest';

export const test = base.extend<{ captureVoiceOver: typeof captureVoiceOver }>({
  captureVoiceOver: async ({ signal }, use) => {
    const controller = new AbortController();
    const testSignal = AbortSignal.any([controller.signal, signal]);
    const pending = new Set<Promise<VoiceOverTranscript>>();

    try {
      await use((url, { signal } = {}) => {
        const capture = captureVoiceOver(url, {
          signal: signal ? AbortSignal.any([testSignal, signal]) : testSignal,
        });

        pending.add(capture);

        const settled = () => {
          pending.delete(capture);
        };
        void capture.then(settled, settled);

        return capture;
      });
    } finally {
      controller.abort();
      await Promise.allSettled(pending);
    }
  },
});
