import type { VoiceOverDesktopCommandReceipt } from '@accesslint/voiceover';

type ActionReceipt = Extract<VoiceOverDesktopCommandReceipt, { actionStatus: string }>;
export type CursorSample = NonNullable<ActionReceipt['after']>;

export function isAutomationOverlay(sample?: CursorSample) {
  return sample?.voiceOverCursor === 'Automation Running';
}

export function checkAnnouncement(
  receipt: ActionReceipt,
  matches: (sample: CursorSample) => boolean,
): 'matched' | 'interrupted' | 'missing' {
  if (isAutomationOverlay(receipt.baseline)) {
    return 'interrupted';
  }

  for (const sample of receipt.samples ?? []) {
    if (isAutomationOverlay(sample)) {
      return 'interrupted';
    }

    if (receipt.outcome === 'observed' && matches(sample)) {
      return 'matched';
    }
  }

  return isAutomationOverlay(receipt.after) ? 'interrupted' : 'missing';
}
