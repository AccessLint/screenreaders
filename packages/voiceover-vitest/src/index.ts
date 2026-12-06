import type { captureVoiceOver } from '@accesslint/voiceover';
import { useVoiceOverCapture } from '@accesslint/voiceover/fixture';
import { test as base } from 'vitest';

export { expect } from 'vitest';

export const test = base.extend<{ captureVoiceOver: typeof captureVoiceOver }>({
  captureVoiceOver: async ({ signal }, use) => useVoiceOverCapture(use, signal),
});
