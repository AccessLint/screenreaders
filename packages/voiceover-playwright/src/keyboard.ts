import { randomUUID } from 'node:crypto';
import type {
  VoiceOverApplicationSession,
  VoiceOverDesktopCommandReceipt,
} from '@accesslint/voiceover';

export type PressTabOptions = {
  /** Use Shift+Tab for backward navigation. Defaults to forward. */
  direction?: 'forward' | 'backward';
  /** Distinct text that both cursors must contain. By default their cursor text must match. */
  target?: string;
  /** Time to observe the cursors after input, from 100 to 5000 ms. Defaults to 5000. */
  observationMs?: number;
};

function normalizeCursorText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

export async function pressTab(
  voiceover: Pick<VoiceOverApplicationSession, 'run'>,
  { direction = 'forward', target, observationMs = 5000 }: PressTabOptions = {},
): Promise<Extract<VoiceOverDesktopCommandReceipt, { actionStatus: string }>> {
  const expected = target === undefined ? undefined : normalizeCursorText(target);

  if (expected === '') {
    throw new TypeError('The Tab target must contain text.');
  }

  const action = direction === 'backward' ? 'shift-tab' : 'tab';
  const receipt = await voiceover.run({
    id: randomUUID(),
    command: { kind: 'act', action, observationMs },
  });

  if (
    receipt.outcome !== 'observed' ||
    !('actionStatus' in receipt) ||
    receipt.actionStatus !== 'sent' ||
    !receipt.baseline ||
    !receipt.after
  ) {
    throw new Error(`Could not send and observe ${action}: ${JSON.stringify(receipt)}`);
  }

  const keyboard = normalizeCursorText(receipt.after.keyboardCursor);
  const cursor = normalizeCursorText(receipt.after.voiceOverCursor);
  const matchingTarget =
    expected === undefined
      ? keyboard === cursor
      : keyboard.includes(expected) && cursor.includes(expected);

  if (
    !keyboard ||
    !cursor ||
    !matchingTarget ||
    keyboard === normalizeCursorText(receipt.baseline.keyboardCursor) ||
    cursor === normalizeCursorText(receipt.baseline.voiceOverCursor)
  ) {
    const destination = expected === undefined ? 'the same new control' : JSON.stringify(target);
    throw new Error(
      `VoiceOver cursor did not follow keyboard focus to ${destination} after ${action}: ${JSON.stringify(receipt)}`,
    );
  }

  return receipt;
}
