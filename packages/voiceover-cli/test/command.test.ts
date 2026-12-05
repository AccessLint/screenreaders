import { expect, test } from 'bun:test';
import { parseCommand } from '../src/command';

test('recognizes both help flags', () => {
  expect(parseCommand(['--help'])).toEqual({ command: 'help' });
  expect(parseCommand(['-h'])).toEqual({ command: 'help' });
});

test('passes the requested URL to the library', () => {
  expect(parseCommand(['open', 'https://example.com/?one=1&two=2'])).toEqual({
    command: 'open',
    url: 'https://example.com/?one=1&two=2',
  });
});

test('reports usage for an absent command, unknown command, or wrong argument count', () => {
  for (const args of [[], ['open'], ['read', 'https://example.com'], ['open', 'https://example.com', 'extra']]) {
    expect(() => parseCommand(args)).toThrow(/^Usage: voiceover open <url>$/);
  }
});
