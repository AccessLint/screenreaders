import { expect, test } from 'bun:test';
import { parseCommand, parseReport } from '../src/voiceover';

test('recognizes both help flags', () => {
  expect(parseCommand(['--help'])).toEqual({ command: 'help' });
  expect(parseCommand(['-h'])).toEqual({ command: 'help' });
});

test('opens a normalized HTTP or HTTPS URL', () => {
  expect(parseCommand(['open', 'https://EXAMPLE.COM'])).toEqual({
    command: 'open',
    url: 'https://example.com/',
  });
  expect(parseCommand(['open', 'http://localhost:8000/fixture.html?ready=1'])).toEqual({
    command: 'open',
    url: 'http://localhost:8000/fixture.html?ready=1',
  });
});

test('reports usage for an absent command, unknown command, or wrong argument count', () => {
  for (const args of [[], ['open'], ['read', 'https://example.com'], ['open', 'https://example.com', 'extra']]) {
    expect(() => parseCommand(args)).toThrow(/^Usage: voiceover open <url>$/);
  }
});

test('rejects relative URLs, file URLs, and URLs with embedded credentials', () => {
  for (const url of ['example.com', 'file:///tmp/example', 'https://user:pass@example.com']) {
    expect(() => parseCommand(['open', url])).toThrow(/Provide an absolute HTTP or HTTPS URL/);
  }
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
