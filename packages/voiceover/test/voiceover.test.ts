import { expect, test } from 'bun:test';
import type { VoiceOverCommand, VoiceOverSession } from '../src';
import { captureTranscript } from '../src/voiceover';

test('captures a transcript by entering the WebKit window and web area', async () => {
  const utterances = [
    'Fixture window',
    'web area',
    'First heading',
    'Second heading',
    'end of main',
  ];
  const commands: VoiceOverCommand[] = [];
  const session: Pick<VoiceOverSession, 'url' | 'run'> = {
    url: 'https://example.com/',
    async run({ command }) {
      commands.push(command);

      return {
        outcome: 'completed',
        dispatch: 'sent',
        source: command.kind === 'read' ? 'current-speech' : 'move-response',
        speech: utterances[commands.length - 1] ?? null,
      };
    },
  };

  expect(await captureTranscript(session)).toEqual({
    url: session.url,
    utterances,
    voiceOverRestored: true,
  });
  expect(commands).toEqual([
    { kind: 'read' },
    { kind: 'move', direction: 'in' },
    { kind: 'move', direction: 'in' },
    { kind: 'move', direction: 'forward' },
    { kind: 'move', direction: 'forward' },
  ]);
});
