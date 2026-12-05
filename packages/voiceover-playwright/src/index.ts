import { captureVoiceOver, type VoiceOverTranscript } from '@accesslint/voiceover';
import { test as base } from '@playwright/test';

export { expect } from '@playwright/test';

export const test = base.extend<{ captureVoiceOver: typeof captureVoiceOver }>({
  captureVoiceOver: [async ({}, use) => {
    const controller = new AbortController();
    const pending = new Set<Promise<VoiceOverTranscript>>();

    try {
      await use((url, { signal } = {}) => {
        const capture = captureVoiceOver(url, {
          signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
        });
        pending.add(capture);
        const settled = () => { pending.delete(capture); };
        void capture.then(settled, settled);
        return capture;
      });
    } finally {
      controller.abort();
      await Promise.allSettled(pending);
    }
  }, { timeout: 45_000 }],
});
