import { randomUUID } from 'node:crypto';
import type { VoiceOverCommand, VoiceOverDirection, VoiceOverSession } from '@accesslint/voiceover';

export type CollectAnnouncementsOptions = {
  /** Maximum cursor moves after reading the current announcement. */
  maxMoves: number;
  /** Choose a direction after each sample, or return undefined to stop. Defaults to forward. */
  next?: (
    speech: string | null,
  ) => VoiceOverDirection | undefined | Promise<VoiceOverDirection | undefined>;
};

export async function collectAnnouncements(
  voiceover: Pick<VoiceOverSession, 'run'>,
  { maxMoves, next = () => 'forward' }: CollectAnnouncementsOptions,
): Promise<string[]> {
  if (!Number.isSafeInteger(maxMoves) || maxMoves < 0) {
    throw new RangeError('maxMoves must be a non-negative safe integer.');
  }

  const walkId = randomUUID();
  const transcript: string[] = [];
  let command: VoiceOverCommand = { kind: 'read' };

  for (let step = 0; step <= maxMoves; step++) {
    const receipt = await voiceover.run({ id: `${walkId}-${step}`, command });
    const source = command.kind === 'read' ? 'cursor-text' : 'move-announcement';

    if (receipt.outcome !== 'completed' || receipt.source !== source) {
      throw new Error(`Expected ${source} at step ${step}: ${JSON.stringify(receipt)}`);
    }

    if (receipt.speech) {
      transcript.push(receipt.speech);
    }

    const direction = await next(receipt.speech);

    if (direction === undefined) {
      break;
    }

    command = { kind: 'move', direction };
  }

  return transcript;
}
