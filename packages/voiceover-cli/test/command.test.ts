import { expect, test } from 'bun:test';

import { parseCommand } from '../src/command';

test('parses lock status and requires a run ID for recovery', () => {
  expect(parseCommand(['lock', 'status'])).toEqual({ command: 'lock-status' });
  expect(parseCommand(['lock', 'recover', 'run-abc'])).toEqual({
    command: 'lock-recover',
    runId: 'run-abc',
  });
  expect(() => parseCommand(['lock', 'recover'])).toThrow(/lock recover <run-id>/);
});

test('parses an open command and preserves its URL', () => {
  expect(parseCommand(['open', 'https://example.com/?one=1&two=2'])).toEqual({
    command: 'open',
    url: 'https://example.com/?one=1&two=2',
  });
});
