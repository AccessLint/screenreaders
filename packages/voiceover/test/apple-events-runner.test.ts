import { expect, test } from 'bun:test';
import { createAppleEventsRunner } from '../src/apple-events-runner';

test('the Apple Events runner returns a changed announcement without replaying a stale phrase', async () => {
  const stop = new AbortController();
  let windowTitle = 'marker';
  let phrase = 'Stale announcement';
  let cursor = 'Heading';
  const moves: string[] = [];
  const runner = createAppleEventsRunner(
    'observer',
    () => stop.abort(),
    async (_, [command, ...args]) => {
      if (command === 'window') {
        return JSON.stringify({ bundleId: 'com.apple.Safari', processId: 123, windowTitle });
      }

      if (command === 'sample') {
        expect(args).toEqual(['123', 'Fixture']);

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
    windowTitle = 'Fixture';
    runner.confirmTarget(windowTitle);
    await runner.waitUntilReady(stop.signal);

    expect(await runner.request('read', stop.signal)).toMatchObject({ speech: 'Heading' });
    expect(await runner.request('forward', stop.signal)).toMatchObject({
      speech: 'Next button',
      cursorProgress: 'changed',
    });
    expect((await runner.request('forward', stop.signal)).speech).toBeUndefined();
    expect(moves).toEqual(['forward 123 Fixture', 'forward 123 Fixture']);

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
