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
