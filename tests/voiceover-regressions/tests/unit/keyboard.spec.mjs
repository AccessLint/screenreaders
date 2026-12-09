import { expect, pressTab } from '@accesslint/voiceover-playwright';
import { test } from '@playwright/test';

const before = { timeMs: 0, keyboardCursor: 'Before', voiceOverCursor: 'Before', phrase: 'Before' };
const after = { timeMs: 1, keyboardCursor: 'Target', voiceOverCursor: 'Target', phrase: 'Target' };

test('a Tab receipt confirms the destination only when both cursors move', async () => {
  const actions = [];
  const voiceover = {
    async run({ command }) {
      actions.push(command);
      return { outcome: 'observed', actionStatus: 'sent', baseline: before, after };
    },
  };

  await expect(pressTab(voiceover, { target: 'Target' })).resolves.toMatchObject({ after });
  expect(actions).toEqual([{ kind: 'act', action: 'tab', observationMs: 5000 }]);
});

test('a stuck VoiceOver cursor fails even when speech and keyboard focus reach the target', async () => {
  const voiceover = {
    async run() {
      return {
        outcome: 'observed',
        actionStatus: 'sent',
        baseline: before,
        after: { ...after, voiceOverCursor: before.voiceOverCursor },
      };
    },
  };

  await expect(pressTab(voiceover, { target: 'Target' })).rejects.toThrow(
    /VoiceOver cursor did not follow keyboard focus/,
  );
});
