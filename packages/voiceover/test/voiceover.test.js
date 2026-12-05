'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseCommand, parseReport } = require('../bin/voiceover.js');

test('recognizes both help flags', () => {
  assert.deepEqual(parseCommand(['--help']), { command: 'help' });
  assert.deepEqual(parseCommand(['-h']), { command: 'help' });
});

test('opens a normalized HTTP or HTTPS URL', () => {
  assert.deepEqual(parseCommand(['open', 'https://EXAMPLE.COM']), {
    command: 'open',
    url: 'https://example.com/',
  });
  assert.deepEqual(parseCommand(['open', 'http://localhost:8000/fixture.html?ready=1']), {
    command: 'open',
    url: 'http://localhost:8000/fixture.html?ready=1',
  });
});

test('reports usage for an absent command, unknown command, or wrong argument count', () => {
  for (const args of [[], ['open'], ['read', 'https://example.com'], ['open', 'https://example.com', 'extra']]) {
    assert.throws(() => parseCommand(args), { message: 'Usage: voiceover open <url>' });
  }
});

test('rejects relative URLs, file URLs, and URLs with embedded credentials', () => {
  for (const url of ['example.com', 'file:///tmp/example', 'https://user:pass@example.com']) {
    assert.throws(() => parseCommand(['open', url]), /Provide an absolute HTTP or HTTPS URL/);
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

  assert.deepEqual(parseReport(log, 'current'), {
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

  assert.deepEqual(parseReport(log, 'current'), {
    utterances: [],
    restored: false,
    attemptedEnable: true,
  });
});
