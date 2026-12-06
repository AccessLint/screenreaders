import { openSession, useVoiceOver, type VoiceOverCommand, type VoiceOverSession } from './session';

export interface CaptureVoiceOverOptions {
  signal?: AbortSignal;
  handleProcessSignals?: boolean;
}

export interface VoiceOverTranscript {
  url: string;
  utterances: string[];
  voiceOverRestored: true;
}

export async function captureVoiceOver(
  input: string | URL,
  { signal, handleProcessSignals }: CaptureVoiceOverOptions = {},
): Promise<VoiceOverTranscript> {
  const scope = await openSession(input, signal, handleProcessSignals);

  return useVoiceOver(scope, (session) => captureTranscript(session, signal), {
    signal,
    reportDiagnostics: true,
  });
}

export async function captureTranscript(
  session: Pick<VoiceOverSession, 'run' | 'url'>,
  signal?: AbortSignal,
): Promise<VoiceOverTranscript> {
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

  for (let i = 0; i < 8; i++) {
    const context = speech?.toLowerCase() ?? '';
    if (context.includes('end of main') || context.includes('end of web content')) break;

    let direction: 'in' | 'forward' = 'forward';
    if (!enteredWindow && context.includes(' window')) {
      enteredWindow = true;
      direction = 'in';
    } else if (
      !enteredWebContent &&
      (context.includes('web content') || context.includes('web area'))
    ) {
      enteredWebContent = true;
      direction = 'in';
    }

    speech = await speak({ kind: 'move', direction });
    if (speech === null) speech = await speak({ kind: 'read' });
  }

  if (!utterances.length) throw new Error('No speech was captured from macOS VoiceOver.');

  return { url: session.url, utterances, voiceOverRestored: true };
}
