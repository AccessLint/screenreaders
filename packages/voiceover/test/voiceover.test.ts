import { expect, test } from 'bun:test';
import { captureVoiceOver } from '../src';
import { parseReport, parseURL } from '../src/voiceover';

test('normalizes HTTP and HTTPS URLs', () => {
  expect(parseURL('https://EXAMPLE.COM')).toBe('https://example.com/');
  expect(parseURL(new URL('http://localhost:8000/fixture.html?ready=1')))
    .toBe('http://localhost:8000/fixture.html?ready=1');
});

test('capture rejects relative URLs, file URLs, and embedded credentials', async () => {
  for (const url of ['example.com', 'file:///tmp/example', 'https://user:pass@example.com']) {
    await expect(captureVoiceOver(url)).rejects.toThrow(/Provide an absolute HTTP or HTTPS URL/);
  }
});

test('capture respects an already aborted signal before checking the desktop', async () => {
  const reason = new Error('Stopped by the caller.');
  await expect(captureVoiceOver('https://example.com', { signal: AbortSignal.abort(reason) }))
    .rejects.toBe(reason);
});

test('collects speech and restoration events only for the current XCTest session', () => {
  const log = [
    'Test launched',
    'ACCESSLINT_VOICEOVER other utterance "Stale speech"',
    'ACCESSLINT_VOICEOVER current enable-attempted',
    'ACCESSLINT_VOICEOVER current utterance "heading level 1 Delivery options"',
    'ACCESSLINT_VOICEOVER current utterance "Continue, button"',
    'ACCESSLINT_VOICEOVER current restored',
  ].join('\r\n');

  expect(parseReport(log, 'current')).toEqual({
    utterances: ['heading level 1 Delivery options', 'Continue, button'],
    restored: true,
    attemptedEnable: true,
  });
});

test('reports restoration as unverified when another session restored VoiceOver', () => {
  const log = [
    'ACCESSLINT_VOICEOVER current enable-attempted',
    'ACCESSLINT_VOICEOVER other restored',
  ].join('\n');

  expect(parseReport(log, 'current')).toEqual({
    utterances: [],
    restored: false,
    attemptedEnable: true,
  });
});
