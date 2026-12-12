import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopJournal } from '../src/desktop-lock';
import { createAppleEventsRunner } from '../src/apple-events-runner';

test('the Apple Events runner returns a changed announcement without replaying a stale phrase', async () => {
  const stop = new AbortController();
  let windowTitle = 'marker';
  let phrase = 'Stale announcement';
  let cursor = 'Heading';
  const moves: string[] = [];
  const runner = createAppleEventsRunner(
    'observer',
    { recordMovePending() {}, recordMoveComplete() {} },
    () => stop.abort(),
    async (_, [command, ...args]) => {
      if (command === 'window') {
        return JSON.stringify({ bundleId: 'com.apple.Safari', processId: 123, windowTitle });
      }

      if (command === 'sample') {
        expect(args).toEqual(['123', 'marker']);

        return JSON.stringify({ phrase, voiceOverCursor: cursor, keyboardCursor: '' });
      }

      expect(command).toBe('move');
      moves.push(args.join(' '));
      cursor = moves.length === 1 ? 'Next button' : 'Another button';
      if (moves.length === 1) {
        phrase = 'Next button';
      }

      return '';
    },
  );
  const running = runner.start({
    signal: stop.signal,
    sessionDeadline: performance.now() + 10_000,
    target: { kind: 'safari', titleMarker: 'marker' },
  });
  try {
    await runner.waitForTargetMatch(stop.signal);
    await runner.waitUntilReady(stop.signal);

    expect(await runner.request('read', stop.signal)).toMatchObject({ speech: 'Heading' });
    expect(await runner.request('forward', stop.signal)).toMatchObject({
      speech: 'Next button',
      cursorProgress: 'changed',
    });
    expect((await runner.request('forward', stop.signal)).speech).toBeUndefined();
    expect(moves).toEqual(['forward 123 marker', 'forward 123 marker']);

    windowTitle = 'Another window';
    await expect(runner.request('forward', stop.signal)).rejects.toMatchObject({
      dispatch: 'not-sent',
    });
    expect(moves).toHaveLength(2);
    expect(stop.signal.aborted).toBe(true);
  } finally {
    stop.abort();
    await running;
  }
});

test.each(['acknowledged', 'unconfirmed'])(
  'cleanup after cancelling an %s move',
  async (outcome) => {
    const dir = mkdtempSync(join(tmpdir(), 'voiceover-move-'));
    const lock = join(dir, 'desktop.lock');
    mkdirSync(lock);
    const journal = createDesktopJournal({ directory: lock, release() {} });
    const stop = new AbortController();
    const runner = createAppleEventsRunner(
      'observer',
      journal,
      () => stop.abort(),
      async (_, [command], signal) => {
        if (command === 'window') {
          return JSON.stringify({
            bundleId: 'com.apple.Safari',
            processId: 123,
            windowTitle: 'marker',
          });
        }

        if (command === 'sample') {
          return JSON.stringify({ phrase: '', voiceOverCursor: 'Heading', keyboardCursor: '' });
        }

        stop.abort();
        await Promise.resolve();
        signal?.throwIfAborted();
        if (outcome === 'unconfirmed') {
          throw new Error('Observer timed out.');
        }

        return '';
      },
    );
    const running = runner.start({
      signal: stop.signal,
      sessionDeadline: performance.now() + 10_000,
      target: { kind: 'safari', titleMarker: 'marker' },
    });
    try {
      await runner.waitForTargetMatch(stop.signal);
      await runner.waitUntilReady(stop.signal);
      const move = runner.request('forward', stop.signal);
      await expect(move).rejects.toMatchObject({
        dispatch: outcome === 'acknowledged' ? 'sent' : 'unknown',
      });
      await running;
      expect(journal.finish('Cancelled').status).toBe(
        outcome === 'acknowledged' ? 'verified' : 'unverified',
      );
      expect(existsSync(lock)).toBe(outcome === 'unconfirmed');
    } finally {
      stop.abort();
      await running;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
