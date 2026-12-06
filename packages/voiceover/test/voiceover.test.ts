import { expect, test } from 'bun:test';
import type { VoiceOverCommand, VoiceOverSession } from '../src';
import { captureTranscript } from '../src/voiceover';

test('captures a transcript by entering the WebKit window and web area', async () => {
  const endMarker = 'Cobalt Meridian fixture complete';
  const utterances = ['Fixture window', 'web area', 'First heading', 'Second heading', endMarker];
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

  expect(await captureTranscript(session, { endMarker })).toEqual({
    url: session.url,
    utterances,
    stopReason: 'marker-reached',
  });
  expect(commands).toEqual([
    { kind: 'read' },
    { kind: 'move', direction: 'in' },
    { kind: 'move', direction: 'in' },
    { kind: 'move', direction: 'forward' },
    { kind: 'move', direction: 'forward' },
  ]);
});
