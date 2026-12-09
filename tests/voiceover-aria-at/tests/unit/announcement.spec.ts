import { expect, test } from '@playwright/test';
import { checkAnnouncement, type CursorSample } from '../../fixtures/aria-at/announcement.js';

const link = 'Navigate forwards from here';
const overlay = 'Automation Running';
const checkbox = 'Lettuce unchecked checkbox';

function sample(timeMs: number, phrase: string): CursorSample {
  return { timeMs, phrase, voiceOverCursor: phrase, keyboardCursor: phrase };
}

function classify(baseline: CursorSample, samples: CursorSample[]) {
  return checkAnnouncement(
    {
      outcome: 'observed',
      actionStatus: 'sent',
      dispatch: 'sent',
      baseline,
      samples,
      after: samples.at(-1),
    },
    ({ phrase }) => phrase === checkbox,
  );
}

test('retries when the overlay steals focus before the keystroke', () => {
  expect(classify(sample(0, overlay), [sample(1, checkbox)])).toBe('interrupted');
});

test('retries when the overlay appears before the expected announcement', () => {
  expect(classify(sample(0, link), [sample(1, overlay), sample(2, checkbox)])).toBe('interrupted');
});

test('keeps a valid announcement collected before the overlay appears', () => {
  expect(classify(sample(0, link), [sample(1, checkbox), sample(2, overlay)])).toBe('matched');
});

test('reports a missing announcement when the overlay never appears', () => {
  expect(classify(sample(0, link), [sample(1, link)])).toBe('missing');
});
