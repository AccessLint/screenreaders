import { withVoiceOver } from '@accesslint/voiceover';
import { test as base } from 'vitest';

export { expect } from 'vitest';

export const test = base.extend<{ withVoiceOver: typeof withVoiceOver }>({
  withVoiceOver: async ({ signal }, use) => {
    const controller = new AbortController();
    const testSignal = AbortSignal.any([signal, controller.signal]);
    const pending = new Set<Promise<unknown>>();

    try {
      await use((url, callback, options) => {
        const sessionSignal = options?.signal
          ? AbortSignal.any([testSignal, options.signal])
          : testSignal;
        const session = withVoiceOver(url, callback, { ...options, signal: sessionSignal });
        pending.add(session);
        const settled = () => pending.delete(session);
        void session.then(settled, settled);

        return session;
      });
    } finally {
      controller.abort();
      await Promise.allSettled(pending);
    }
  },
});
