import { openSession, useVoiceOver, type VoiceOverCommand, type VoiceOverSession } from './session';

export interface CaptureVoiceOverOptions {
  signal?: AbortSignal;
  handleProcessSignals?: boolean;
  endMarker?: string;
}

const captureMoveLimit = 8;

export interface VoiceOverTranscript {
  url: string;
  utterances: string[];
  voiceOverRestored: true;
  stopReason: 'marker-reached' | 'move-limit';
}

export async function captureVoiceOver(
  input: string | URL,
  { signal, handleProcessSignals, endMarker }: CaptureVoiceOverOptions = {},
): Promise<VoiceOverTranscript> {
  const scope = await openSession(input, signal, handleProcessSignals);
  const transcript = await useVoiceOver(
    scope,
    (session) => captureTranscript(session, { signal, endMarker }),
    {
      signal,
      reportDiagnostics: true,
    },
  );

  return { ...transcript, voiceOverRestored: true };
}

export async function captureTranscript(
  session: Pick<VoiceOverSession, 'run' | 'url'>,
  { signal, endMarker }: Pick<CaptureVoiceOverOptions, 'signal' | 'endMarker'> = {},
): Promise<Omit<VoiceOverTranscript, 'voiceOverRestored'>> {
  const marker = endMarker?.trim();
  const utterances: string[] = [];
  let commandId = 0;

  async function speak(command: VoiceOverCommand): Promise<string | null> {
    const receipt = await session.run({ id: String(++commandId), command }, { signal });
    if (receipt.outcome !== 'completed') {
      throw new Error('reason' in receipt ? receipt.reason : 'VoiceOver capture was interrupted.');
    }

    if (receipt.speech) utterances.push(receipt.speech);

    return receipt.speech;
  }

  let speech = await speak({ kind: 'read' });
  let enteredWindow = false;
  let enteredWebContent = false;

  const markerReached = () => Boolean(marker && speech?.includes(marker));

  for (let move = 0; move < captureMoveLimit && !markerReached(); move++) {
    const container = containerFromSpeech(speech);
    let direction: 'in' | 'forward' = 'forward';
    if (!enteredWindow && container === 'window') {
      enteredWindow = true;
      direction = 'in';
    } else if (!enteredWebContent && container === 'web-content') {
      enteredWebContent = true;
      direction = 'in';
    }

    speech = await speak({ kind: 'move', direction });
    if (speech === null) speech = await speak({ kind: 'read' });
  }

  if (!utterances.length) throw new Error('No speech was captured from macOS VoiceOver.');

  return {
    url: session.url,
    utterances,
    stopReason: markerReached() ? 'marker-reached' : 'move-limit',
  };
}

function containerFromSpeech(speech: string | null): 'window' | 'web-content' | undefined {
  const context = (speech ?? '').toLowerCase();
  const lastSeparator = context.lastIndexOf(',');
  const role = context.slice(lastSeparator + 1).trim();

  if (/(^| )window$/.test(role)) return 'window';

  if (/(^| )web (area|content)$/.test(role)) return 'web-content';
}
